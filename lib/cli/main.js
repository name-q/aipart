// 命令入口：解析参数、准备界面，再分派到各个命令。
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { agents } from '../ai/client.js';
import { credentialSession } from '../auth/credential-session.js';
import { docNames, defaultDocs, optionalDocs, requiredPaths } from '../project/docs.js';
import { apply, change, json, read, recover } from '../project/files.js';
import { findRoot, init, manifest } from '../project/project.js';
import { rules, saveRule, snapshot } from '../project/rules.js';
import { dataPrefix, localPrefix, renameDatabase } from '../project/storage.js';
import { switchClient } from '../task/session.js';
import {
  tty,
  confirm as approve,
  heading,
  multiple,
  notify,
  panel,
  question,
  useShell,
} from '../ui/index.js';
import { version } from '../version.js';
import { changedFiles, setLevel, stagesSummary, statusLabels, toolNames } from './format.js';
import { chooseAgent, choice } from './prompts.js';
import { createConnect } from './connect.js';
import { createAttempt } from './run-task.js';
import { dashboard } from './dashboard.js';

const usage = [
  'aipart init [--ai <openai|claude|deepseek>] [--docs exec-plans,product-specs,design-docs] [--model 模型] [--offline] [--yes]',
  'aipart             打开控制台',
  'aipart check [--json]',
  'aipart ask [约定] [--ai 工具] [--yes]',
  'aipart sync        [--ai 工具] [--yes]',
  'aipart enable <规则编号> [code|commit|ci] [warn|error]',
  'aipart disable <规则编号> [code|commit|ci]',
  'aipart ai use <工具> [--team]',
  '',
  '--full-access  AI 写文件和执行命令时不再逐项询问（本次运行有效）',
  '--plain        不使用全屏界面，按行输出',
  'aipart recover',
].join('\n');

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
};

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
    const status = read(root, 'AGENTS.md') === null ? '未接入' : '已有项目指引，尚未接入';
    console.log(
      values.json ? JSON.stringify({ initialized: false, status }) : status + '，请运行 aipart init',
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
  const archive =
    state.archive.state === 'stale' ? '已过期' : state.archive.state === 'missing' ? '未建立' : '正常';
  console.log(
    '当前 ' +
      state.ai +
      ' · 项目推荐 ' +
      state.defaultAI +
      ' · 档案 ' +
      archive +
      ' · 启用 ' +
      state.rules.filter((rule) => rule.enabled).length +
      ' 条',
  );
  for (const rule of state.rules)
    console.log(
      rule.id,
      rule.enabled ? '开' : '关',
      statusLabels[rule.status] ?? rule.status,
      rule.title,
      stagesSummary(rule),
    );
  for (const issue of state.issues) console.error(issue);
  if (state.issues.length) process.exitCode = 1;
}

export async function main(argv = process.argv.slice(2)) {
  const {
    values,
    positionals: [first, ...args],
  } = parseArgs({ args: argv, allowPositionals: true, options });
  if (values.version) return console.log(version);
  if (values.help) return console.log(usage);

  const root = findRoot(process.cwd());
  if (renameDatabase(root))
    console.error('项目数据已从 .aipart.sqlite 改名为 .aipart，请一并提交。');
  const credentials = credentialSession(root);
  await openScreen(root, values, first);
  if (first === 'recover') return recover(root);
  const cmd = first ?? (tty && read(root, manifest) === null ? 'init' : 'check');

  const sessionModels = new Map();
  const context = { root, values, credentials, sessionModels };
  const connect = createConnect(context);
  const attempt = createAttempt({ ...context, connect });
  const confirm = () => values.yes || approve('保存以上改动？');
  const currentAI = () => {
    const ai = values.ai ?? snapshot(root).ai;
    if (!agents.includes(ai)) throw Error('请运行 aipart init 重新选择工具。');
    return ai;
  };

  const commands = {
    async select(name) {
      const edits = switchClient(root, name, values.team);
      panel('切换工具', [toolNames[name], ...changedFiles(edits)]);
      if (!tty || (await confirm())) apply(root, edits);
    },
    async sync(ai) {
      const name = ai ?? snapshot(root).ai;
      if (!agents.includes(name)) throw Error('请运行 aipart init 重新选择工具。');
      await attempt(name, 'reconcile');
    },
    async land(id) {
      await attempt(currentAI(), 'land', id);
    },
    async ask(request) {
      const ai = currentAI();
      let text = request;
      if (!text && tty) text = await question('希望项目遵循哪条约定？');
      if (!text?.trim()) throw Error('约定不能为空');
      return attempt(ai, 'rule', text.trim());
    },
  };
  const openDashboard = () => dashboard({ root, values, commands });

  const chooseDocs = async () => {
    if (values.docs !== undefined)
      return values.docs
        .split(',')
        .map((name) => name.trim())
        .filter(Boolean);
    if (!tty) return undefined;
    const saved = JSON.parse(read(root, manifest) ?? '{}');
    const current = saved.docs ?? defaultDocs;
    panel('项目文档', [
      '必建：' + requiredPaths.join('、'),
      '这些文件由 aipart 建好骨架，内容由 AI 或开发者补充。',
    ]);
    return multiple(
      '按需勾选其他文档（可不选）',
      docNames.map((name) => ({
        ...choice(name, optionalDocs[name].label, optionalDocs[name].description),
        checked: current.includes(name),
      })),
      { required: false },
    );
  };

  if (cmd === 'init') {
    if (tty) heading('项目设置', '选择工具  →  描述项目  →  选择文档  →  AI 落实');
    const selected = read(root, manifest) === null ? undefined : snapshot(root).ai;
    const ai = values.ai ?? (await chooseAgent(selected));
    if (!agents.includes(ai)) throw Error('请选择 ' + agents.join(' / '));
    let description = '';
    if (tty && !values.yes)
      description = (
        await question('用一句话描述这个项目（可以跳过）', { optional: true })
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
      panel('建立项目骨架', [
        ...changedFiles(edits),
        ...touched.map((edit) => '修改已有文件 ' + edit.name),
      ]);
      if (tty && touched.length && !(await confirm())) return;
      apply(root, edits);
    }
    if (values.offline) {
      panel('已完成本地骨架', ['没有调用 AI。之后可以运行 aipart sync 完成档案和规则。']);
      return;
    }
    const result = await attempt(ai, 'init', description, { initial: true });
    if (!result) return;
    credentials.flush();
    if (tty) return openDashboard();
    return;
  }
  if (cmd === 'ask') return commands.ask(args.join(' '));
  if (cmd === 'sync') return commands.sync(values.ai);
  if (cmd === 'ai' && args[0] === 'use') return commands.select(args[1]);
  if (cmd === 'check') {
    if (tty && !values.json && read(root, manifest) !== null) return openDashboard();
    return printCheck(root, values);
  }
  if (cmd === 'enable' || cmd === 'disable') {
    const item = rules(root).find((rule) => rule.id === args[0]);
    if (!item) throw Error('没有这个规则');
    const level =
      cmd === 'enable' ? (args[2] === 'off' ? false : (args[2] ?? 'warn')) : false;
    const next = setLevel(item, args[1], level);
    apply(root, [saveRule(root, next, item)]);
    notify('已保存：' + item.title + '，状态为待落地。');
    if (values.yes || tty) return commands.land(item.id);
    notify('运行 aipart sync 让 AI 落实，或在命令后加 --yes 立即落实。');
    return;
  }
  throw Error('未知命令：' + [cmd, ...args].join(' '));
}
