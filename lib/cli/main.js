// 命令入口：解析参数、准备界面，再分派到各个命令。
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { agents } from '../ai/client.js';
import { credentialSession } from '../auth/credential-session.js';
import { listenBridge } from '../platform/bridge.js';
import { existingImport } from '../platform/bundle.js';
import { docNames, defaultDocs, optionalDocs, requiredPaths } from '../project/docs.js';
import { apply, change, json, read, recover } from '../project/files.js';
import { findRoot, init, manifest } from '../project/project.js';
import { rules, saveRule, snapshot } from '../project/rules.js';
import { dataPrefix, localPrefix, renameDatabase } from '../project/storage.js';
import { switchClient } from '../task/session.js';
import {
  tty,
  confirm as approve,
  currentShell,
  heading,
  multiple,
  notify,
  panel,
  question,
  refresh,
  useShell,
} from '../ui/index.js';
import { createPlainShell } from '../ui/plain.js';
import { version } from '../version.js';
import { isLocale, setLocale, t } from '../i18n/index.js';
import { changedFiles, clean, ruleDetails, setLevel, stagesSummary, statusLabels, toolNames } from './format.js';
import { chooseAgent, choice } from './prompts.js';
import { createConnect } from './connect.js';
import { createAttempt, reviewInBackground } from './run-task.js';
import { dashboard } from './dashboard.js';
import { latestRevision, publishingAccount } from './rule-sync.js';
import { autoPublish } from './upload.js';
import { openRepairs, repairSync } from './repair.js';

// 用法说明在调用时取词，跟随 --lang。
const usage = () => t('cli.usage').join('\n');

const options = {
  ai: { type: 'string' },
  yes: { type: 'boolean' },
  help: { type: 'boolean' },
  version: { type: 'boolean' },
  json: { type: 'boolean' },
  team: { type: 'boolean' },
  offline: { type: 'boolean' },
  model: { type: 'string' },
  docs: { type: 'string' },
  'full-access': { type: 'boolean' },
  plain: { type: 'boolean' },
  lang: { type: 'string' },
  en: { type: 'boolean' },
  // Platform 投稿与 Market
  status: { type: 'string' },
  watch: { type: 'boolean' },
  reason: { type: 'string' },
  type: { type: 'string' },
  category: { type: 'string' },
  stack: { type: 'string' },
  primary: { type: 'string' },
  revision: { type: 'string' },
  dir: { type: 'string' },
  local: { type: 'boolean' },
  name: { type: 'string' },
  target: { type: 'string' },
  package: { type: 'string' },
  verify: { type: 'boolean' },
  // 统一推送、脚手架执行与本机桥接
  scaffold: { type: 'string' },
  projects: { type: 'string' },
  repo: { type: 'string' },
  config: { type: 'string' },
  tag: { type: 'string' },
  port: { type: 'string' },
  url: { type: 'string' },
  token: { type: 'string' },
  user: { type: 'string' },
  password: { type: 'string' },
  'dry-run': { type: 'boolean' },
  // 统一解决方案蒸馏与发布
  git: { type: 'boolean' },
  namespace: { type: 'string' },
  slug: { type: 'string' },
  public: { type: 'boolean' },
  private: { type: 'boolean' },
  'run-checks': { type: 'boolean' },
  'no-validation': { type: 'boolean' },
};

// 界面语言：--lang en、--en、-en 或 AIPART_LANG=en，默认中文。
// -en 不是标准写法，先换成 --en 再交给 parseArgs。
export function pickLocale(argv, env = process.env) {
  const args = argv.map((arg) => (arg === '-en' ? '--en' : arg));
  const lang = args.includes('--en')
    ? 'en'
    : (args.find((arg) => arg.startsWith('--lang='))?.slice(7) ??
      (args.includes('--lang') ? args[args.indexOf('--lang') + 1] : undefined) ??
      env.AIPART_LANG);
  return { args, lang: isLocale(lang) ? lang : 'zh' };
}

async function openScreen(root, values, first) {
  const fullScreen =
    tty &&
    !values.plain &&
    !values.json &&
    !values.yes &&
    process.env.AIPART_PLAIN !== '1' &&
    process.env.TERM !== 'dumb' &&
    !['recover', 'enable', 'disable'].includes(first);
  if (!fullScreen) return;
  let branch = '';
  try {
    branch = execFileSync('git', ['branch', '--show-current'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    branch = '';
  }
  const { createScreenShell } = await import('../ui/screen.js');
  useShell(
    await createScreenShell({
      project: path.basename(root),
      branch,
      noSplash: process.env.AIPART_NO_SPLASH === '1',
      noAnimation: process.env.AIPART_NO_ANIMATION === '1' || 'CI' in process.env,
    }),
  );
}

function printCheck(root, values) {
  if (read(root, manifest) === null) {
    const status =
      read(root, 'AGENTS.md') === null ? t('cli.check.notInitialized') : t('cli.check.hasGuide');
    console.log(
      values.json
        ? JSON.stringify({ initialized: false, status })
        : t('cli.check.runInit', { status }),
    );
    if (values.json) process.exitCode = 1;
    return;
  }
  const state = snapshot(root);
  if (values.json) {
    console.log(JSON.stringify(state, null, 2));
    if (state.issues.length) process.exitCode = 1;
    return;
  }
  // 基础文件变了但还没复核（review）不算问题，复核要调用 AI，check 不做。
  const archive = ['drift', 'outdated'].includes(state.archive.state)
    ? t('cli.check.archiveStale')
    : state.archive.state === 'missing'
      ? t('cli.check.archiveMissing')
      : t('cli.check.archiveOk');
  console.log(
    t('cli.check.summary', {
      ai: state.ai,
      defaultAI: state.defaultAI,
      archive,
      count: state.rules.filter((rule) => rule.enabled).length,
    }),
  );
  for (const rule of state.rules)
    console.log(
      '#' + rule.no,
      rule.id,
      rule.enabled ? t('cli.check.on') : t('cli.check.off'),
      statusLabels[rule.status] ?? rule.status,
      rule.title,
      stagesSummary(rule),
    );
  for (const issue of state.issues) console.error(issue);
  if (state.issues.length) process.exitCode = 1;
}

export async function main(argv = process.argv.slice(2)) {
  const picked = pickLocale(argv);
  setLocale(picked.lang);
  const {
    values,
    positionals: [first, ...args],
  } = parseArgs({ args: picked.args, allowPositionals: true, options });
  if (values.version) return console.log(version);
  if (values.help) return console.log(usage());

  const root = findRoot(process.cwd());
  // Platform 入口独立于项目与模型连接：不读项目数据库、不打开全屏界面，未初始化的目录也能用。
  if (first === 'platform') {
    const { createPlatform } = await import('./platform.js');
    return createPlatform({ root, values })(args[0], args.slice(1));
  }
  // Market 同样独立于项目数据库与模型连接
  if (first === 'market') {
    const { createPlatform } = await import('./platform.js');
    return createPlatform({ root, values }).market(args[0], args.slice(1));
  }
  // 统一经验规则/脚手架登录、推送、拉取应用、四步脚手架执行与本机桥接
  if (first === 'login') {
    const { runLoginCommand } = await import('./push.js');
    return runLoginCommand({ root, values });
  }
  if (first === 'distill') {
    const { runDistillCommand } = await import('./solution.js');
    return runDistillCommand({ root, values, args });
  }
  if (first === 'publish') {
    const { runPublishCommand } = await import('./solution.js');
    return runPublishCommand({ root, values, args });
  }
  if (first === 'push') {
    const { createPush } = await import('./push.js');
    return createPush({ root, values })(args[0], args.slice(1));
  }
  if (first === 'pull') {
    const { runPullCommand } = await import('./push.js');
    return runPullCommand({ root, values, args });
  }
  if (first === 'apply') {
    const { runApplyCommand } = await import('./push.js');
    return runApplyCommand({ root, values, args, onRule: async (target, request) => {
      const shell = currentShell();
      if (values.json) useShell(createPlainShell({ interactive: tty, write: console.error }));
      try {
        return await runProjectCommand({ root: target, values, request });
      } finally {
        if (values.json) useShell(shell);
      }
    } });
  }
  if (first === 'bridge') {
    const { runBridgeCommand } = await import('./push.js');
    return runBridgeCommand({ root, values, onRule: tty ? (request) =>
      runProjectCommand({ root, values: { ...values, yes: false }, request }) : undefined });
  }
  if (first === 'scaffold' && args[0] === 'apply') {
    const { runScaffoldApplyCommand } = await import('./push.js');
    return runScaffoldApplyCommand({ root, values, args: args.slice(1) });
  }
  if (renameDatabase(root))
    console.error(t('cli.main.renamed'));
  if (first === 'recover') return recover(root);
  const initialized = tty && (!first || first === 'check') && read(root, manifest) !== null;
  const cmd = first ?? (tty && !initialized ? 'init' : 'check');
  const interactive = tty && !values.json && !values.yes && !values.offline;
  const autoBridge = interactive && (cmd === 'init' || (cmd === 'check' && initialized));
  const sync = repairSync();
  const inbox = { pending: null };
  let bridge;
  let bridgeError;
  try {
    await openScreen(root, values, first);
    if (autoBridge) {
      try {
        bridge = await listenBridge({
          workspace: root, port: values.port, onPair: () => void sync.start(),
          onRule(request) {
            // 只打断空闲的控制台菜单，不能抢占其他确认框或正在运行的 AI 任务。
            if (inbox.pending || !refresh()) throw Error(t('cli.incoming.busy'));
            inbox.pending = request;
            return { ok: true, queued: true, message: t('cli.incoming.queued') };
          },
        });
        bridge.server.unref();
      } catch (error) {
        if (cmd === 'init') panel(t('cli.main.bridgeFailed'), [error.message], 'warn');
        else bridgeError = error.message;
      }
    }
    return await runProjectCommand({ root, values, cmd, args, sync, bridgeError, inbox });
  } finally {
    if (bridge?.server.listening) bridge.server.close();
    sync.stop();
  }
}

async function runProjectCommand({ root, values, cmd, args, sync, bridgeError, inbox, request }) {
  const credentials = credentialSession(root);
  const sessionModels = new Map();
  const context = { root, values, credentials, sessionModels };
  const connect = createConnect(context);
  const attempt = createAttempt({ ...context, connect });
  const confirm = () => values.yes || approve(t('cli.main.saveChanges'));
  const currentAI = () => {
    const ai = values.ai ?? snapshot(root).ai;
    if (!agents.includes(ai)) throw Error(t('cli.main.rechooseTool'));
    return ai;
  };

  const commands = {
    async select(name) {
      const edits = switchClient(root, name, values.team);
      panel(t('cli.main.switchTool'), [toolNames[name], ...changedFiles(edits)]);
      if (!tty || (await confirm())) apply(root, edits);
    },
    async sync(ai) {
      const name = ai ?? snapshot(root).ai;
      if (!agents.includes(name)) throw Error(t('cli.main.rechooseTool'));
      await attempt(name, 'reconcile');
    },
    async land(id, action) {
      return attempt(currentAI(), 'land', id, { action });
    },
    async incoming(item) {
      const lines = item.description.split('\n').map(clean);
      panel(t('cli.incoming.preview', { id: item.ruleId }), lines);
      if (!(await approve(t('cli.incoming.confirm', { root: clean(root) }), { paged: true }))) return null;
      return commands.ask(lines.join('\n'), item);
    },
    async modify(rule) {
      const change = await question(t('cli.versions.intent', { title: rule.title }));
      if (change?.trim()) return commands.ask(change, undefined, { target: rule });
    },
    async update(rule, state) {
      const revision = await latestRevision(rule, state);
      if (revision) return commands.ask(t('cli.versions.update', { version: state.remote.version }), undefined, revision);
    },
    async ask(request, source, revision) {
      if (source) {
        const duplicate = existingImport(root, source);
        if (duplicate) {
          notify(duplicate.message);
          return duplicate;
        }
      }
      const ai = currentAI();
      let text = request;
      if (!text && tty) text = await question(t('cli.main.askRule'));
      if (!text?.trim()) throw Error(t('cli.main.ruleEmpty'));
      const account = !source && !revision?.remote && tty && !values.yes && !values.offline && !values.json
        ? await publishingAccount() : undefined;
      const result = await attempt(ai, 'rule', text.trim(), { source, revision, account });
      const landed = result?.receipt?.rules[0];
      if (account?.publish && landed?.status === 'landed' && !result.notSaved && !result.receipt.unfinished.length)
        await autoPublish(root, landed, account);
      // 已有规则覆盖了这条约定：按用户的选择去启用、查看或重新落实那条规则。
      const rule = result?.rule;
      if (result?.redirect === 'enable' && rule) {
        const next = setLevel(rule, undefined, 'warn');
        apply(root, [saveRule(root, { ...next, stages: rule.stages }, rule)]);
        return commands.land(rule.id, 'enable');
      }
      if (result?.redirect === 'reland' && rule) return commands.land(rule.id);
      if (result?.redirect === 'view' && rule) {
        panel(t('cli.rule.heading', { no: rule.no, title: rule.title }), ruleDetails(rule));
        return result;
      }
      return result;
    },
  };
  const openDashboard = async (repairOnly = false) => {
    const repair = () => {
      let ai;
      return openRepairs({
        root, sync, standalone: repairOnly,
        async execute(type, run) {
          ai ??= values.ai ?? (read(root, manifest) === null ? null : snapshot(root).ai) ?? await chooseAgent();
          if (!agents.includes(ai)) throw Error(t('cli.main.rechooseTool'));
          return attempt(ai, type, run);
        },
      });
    };
    if (!values.offline) void sync.start();
    if (repairOnly) return repair();
    return dashboard({
      root,
      values,
      bridgeError,
      inbox,
      commands: { ...commands, repair },
      background: (ai) =>
        reviewInBackground({ root, ai, model: connect.selectedModel?.(ai), credentials }),
    });
  };

  const chooseDocs = async () => {
    if (values.docs !== undefined)
      return values.docs
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean);
    if (!tty) return undefined;
    const saved = JSON.parse(read(root, manifest) ?? '{}');
    const current = saved.docs ?? defaultDocs;
    panel(t('cli.docs.title'), [
      t('cli.docs.required', { paths: requiredPaths.join(t('cli.common.listSep')) }),
      t('cli.docs.note'),
    ]);
    return multiple(
      t('cli.docs.pick'),
      docNames.map((name) => ({
        ...choice(name, optionalDocs[name].label, optionalDocs[name].description),
        checked: current.includes(name),
      })),
      { required: false },
    );
  };

  if (cmd === 'init') {
    if (tty) heading(t('cli.init.title'), t('cli.init.steps'));
    const selected = read(root, manifest) === null ? undefined : snapshot(root).ai;
    const ai = values.ai ?? (await chooseAgent(selected));
    if (!agents.includes(ai)) throw Error(t('cli.init.chooseAgent', { agents: agents.join(' / ') }));
    let description = '';
    if (tty && !values.yes)
      description = (
        await question(t('cli.init.describe'), { optional: true })
      ).trim();
    const docs = await chooseDocs();
    const edits = init(root, ai, true, docs);
    const personal = JSON.parse(read(root, '@local/settings.json') ?? '{}');
    if (personal.ai !== ai)
      edits.push(change(root, '@local/settings.json', json({ ...personal, ai })));
    if (edits.some((edit) => edit.before !== edit.after)) {
      const touched = edits.filter(
        (edit) =>
          edit.before !== null &&
          edit.before !== edit.after &&
          !edit.name.startsWith(dataPrefix) &&
          !edit.name.startsWith(localPrefix),
      );
      panel(t('cli.init.skeleton'), [
        ...changedFiles(edits),
        ...touched.map((edit) => t('cli.init.modified', { name: edit.name })),
      ]);
      if (tty && touched.length && !(await confirm())) return;
      apply(root, edits);
    }
    if (values.offline) {
      panel(t('cli.init.offlineTitle'), [t('cli.init.offlineBody')], 'ok');
      return;
    }
    const result = await attempt(ai, 'init', description, { initial: true });
    if (!result) return;
    credentials.flush();
    if (tty) return openDashboard();
    return;
  }
  if (cmd === 'repair') {
    if (!tty || values.yes || values.json) throw Error(t('repair.interactive'));
    return openDashboard(true);
  }
  if (request) return tty && !values.yes ? commands.incoming(request) : commands.ask(request.description, request);
  if (cmd === 'ask') return commands.ask(args.join(' '));
  // reconcile：抹平规则和项目之间的差异。sync 是旧名字，保留兼容。
  if (cmd === 'reconcile' || cmd === 'sync') return commands.sync(values.ai);
  if (cmd === 'ai' && args[0] === 'use') return commands.select(args[1]);
  if (cmd === 'check') {
    if (tty && !values.json && read(root, manifest) !== null) return openDashboard();
    return printCheck(root, values);
  }
  if (cmd === 'enable' || cmd === 'disable') {
    // 可以用序号（2）或编号（uuid）指定规则。
    const item = rules(root).find((rule) => rule.id === args[0] || String(rule.no) === args[0]);
    if (!item) throw Error(t('cli.main.noRule'));
    const level =
      cmd === 'enable' ? (args[2] === 'off' ? false : (args[2] ?? 'warn')) : false;
    const next = setLevel(item, args[1], level);
    apply(root, [saveRule(root, next, item)]);
    notify(t('cli.main.saved', { title: item.title }));
    const action =
      item.enabled !== next.enabled ? (next.enabled ? 'enable' : 'disable') : 'adjust';
    if (values.yes || tty) return commands.land(item.id, action);
    notify(t('cli.main.syncHint'));
    return;
  }
  throw Error(t('cli.main.unknownCommand', { command: [cmd, ...args].join(' ') }));
}
