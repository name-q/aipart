#!/usr/bin/env node
import { parseArgs } from 'node:util';
import {
  tty,
  menu,
  searchableMenu,
  secret,
  multiple,
  question,
  confirm as approve,
  heading,
  panel,
  progress,
  stagesLabels,
  ruleDetails,
} from '../lib/ui.js';
import { apply, change, json, read, recover } from '../lib/files.js';
import { agents, findRoot, init, manifest, rules } from '../lib/project.js';

import {
  snapshot,
  updateRule,
  stageNames,
  validateScope,
} from '../lib/rules.js';

import { accept, drafts, propose, switchClient } from '../lib/session.js';

import { installHook } from '../lib/hooks.js';
import { check as lint } from '../lib/gate.js';

import {
  databaseName,
  dataPrefix,
  localPrefix,
  renameDatabase,
} from '../lib/storage.js';
import { modelCatalog, connect, signIn } from '../lib/client.js';
import {
  defaultDocs,
  docNames,
  optionalDocs,
  requiredPaths,
} from '../lib/docs.js';
import { inspect } from '../lib/inspect.js';
import {
  isApiClient,
  apiKeyName,
  useApiKey,
  useChatGPT,
  hasCredential,
} from '../lib/api-client.js';
import { signInWithChatGPT } from '../lib/chatgpt-auth.js';
import { configureClaude, claudeCredential } from '../lib/claude-connection.js';
import { credentialSession } from '../lib/credential-session.js';
const toolNames = {
  openai: 'OpenAI',
  claude: 'Claude Code',
  deepseek: 'DeepSeek',
};
function changedFiles(edits) {
  return [
    ...new Set(
      edits
        .filter((e) => e.before !== e.after && !e.name.startsWith(localPrefix))
        .map((e) => (e.name.startsWith(dataPrefix) ? databaseName : e.name)),
    ),
  ];
}
const choice = (value, name, description) => ({ value, name, description });
function chooseAgent(selected) {
  return menu(
    '选择你使用的工具',
    agents.map((name) =>
      choice(
        name,
        toolNames[name],
        isApiClient(name)
          ? name === 'openai'
            ? '使用 ChatGPT 登录或 OpenAI API Key'
            : '使用 ' + apiKeyName(name) + ' 直接访问服务'
          : '支持官方 Key、第三方地址或本机 Claude Code 设置',
      ),
    ),
    selected,
  );
}
function toggle(item, stage, enabled) {
  const next = structuredClone(item);
  if (stage) {
    if (!stageNames.includes(stage) || !(stage in next.stages))
      throw Error('规则没有这个阶段');
    next.levels ??= {};
    if (next.stages[stage]) next.levels[stage] = next.stages[stage];
    next.stages[stage] = enabled ? (next.levels[stage] ?? 'warn') : false;
  } else next.enabled = enabled;
  return next;
}
async function main() {
  const {
    values,
    positionals: [cmd, ...args],
  } = parseArgs({
    allowPositionals: true,
    options: {
      ai: { type: 'string' },
      yes: { type: 'boolean' },
      upgrade: { type: 'boolean' },
      help: { type: 'boolean' },
      version: { type: 'boolean' },
      json: { type: 'boolean' },
      scope: { type: 'string' },
      stages: { type: 'string' },
      resume: { type: 'string' },
      team: { type: 'boolean' },
      offline: { type: 'boolean' },
      model: { type: 'string' },
      docs: { type: 'string' },
    },
  });
  if (values.version) return console.log('0.1.0');
  if (!cmd || values.help)
    return console.log(
      'aipart init --ai <openai|claude|deepseek> [--docs exec-plans,decisions,product] [--upgrade] [--model 模型] [--offline] [--yes]\naipart check [--json]\naipart ask [需求] [--scope 路径] [--stages guide,code,commit,ci] [--resume 编号]\naipart ai use <工具> [--team]\naipart accept <草案编号>\naipart enable|disable <规则编号> [阶段]\naipart hooks install\naipart lint <commit|ci>\naipart recover',
    );
  const root = findRoot(process.cwd());
  if (renameDatabase(root))
    console.error('项目数据已从 .aipart.sqlite 改名为 .aipart，请一并提交。');
  const credentials = credentialSession(root);
  if (cmd === 'hooks' && args[0] === 'install') {
    snapshot(root);
    return installHook(root);
  }
  if (cmd === 'lint') {
    process.exitCode = await lint(root, args[0] ?? 'ci');
    return;
  }
  if (cmd === 'recover') return recover(root);
  const confirm = () => values.yes || approve('保存以上改动？');
  const sessionModels = new Map();
  const modelFile = (ai) => '@local/model-' + ai + '.txt';
  const selectedModel = (ai, includeOverride = true) =>
    sessionModels.get(ai) ??
    (includeOverride ? values.model : undefined) ??
    read(root, modelFile(ai)) ??
    undefined;
  const login = async (ai) => {
    try {
      if (isApiClient(ai)) {
        const key = await secret('输入 ' + toolNames[ai] + ' API Key');
        useApiKey(ai, key);
        credentials.changed(ai);
      } else {
        signIn(root, ai);
        credentials.localClaude();
      }
    } catch (error) {
      if (error.name === 'ExitPromptError' || error.name === 'AbortPromptError')
        throw error;
      panel('认证未完成', [error.message]);
    }
  };
  const chooseClaudeConnection = async () => {
    for (;;) {
      const mode = await menu('Claude Code 连接方式', [
        ...(claudeCredential()
          ? [choice('current', '继续使用已保存的连接')]
          : []),
        choice('local', '沿用本机 Claude Code 设置'),
        choice('official', 'Anthropic 官方 API Key'),
        choice('gateway', '第三方服务 URL + Key'),
      ]);
      if (mode === 'current') return;
      if (mode === 'local') {
        credentials.localClaude();
        return;
      }
      try {
        const base =
          mode === 'gateway'
            ? (await question('Claude 兼容服务的 URL')).trim()
            : undefined;
        const header =
          mode === 'gateway'
            ? await menu('第三方服务的认证方式', [
                choice('bearer', 'Bearer Token', 'Authorization: Bearer'),
                choice('api-key', 'API Key', 'x-api-key'),
              ])
            : 'api-key';
        const key = await secret('输入 Claude API Key');
        configureClaude({ base, key, header });
        credentials.changed('claude');
        return;
      } catch (error) {
        if (
          error.name === 'ExitPromptError' ||
          error.name === 'AbortPromptError'
        )
          throw error;
        panel('Claude Code 配置未完成', [error.message]);
      }
    }
  };
  const chatgptLogin = async (newAccount = false) => {
    try {
      useChatGPT(
        await signInWithChatGPT({
          newAccount,
          show: (url) => {
            panel('等待 ChatGPT 授权', [
              '请在浏览器完成登录。如果浏览器没有打开，请访问下方链接。',
              url,
            ]);
          },
        }),
      );
      credentials.changed('openai');
      credentials.verified('openai');
      panel('ChatGPT 已连接', ['正在从 OpenAI 读取此账号的模型列表。']);
    } catch (error) {
      panel('ChatGPT 登录未完成', [error.message]);
    }
  };
  const chooseModel = async (ai, current, { initial = false } = {}) => {
    for (;;) {
      let models = [];
      let catalogError;
      try {
        models = await progress('读取 ' + toolNames[ai] + ' 的模型列表', () =>
          credentials.run(ai, () => modelCatalog(root, ai)),
        );
        if (models.length) credentials.verified(ai);
      } catch (error) {
        catalogError = error;
      }
      if (!models.length)
        panel('暂无模型列表', [
          catalogError?.message ??
            '请确认客户端已安装并登录，或输入已知的模型 ID。',
        ]);
      const choices = [
        ...(ai === 'openai' && !models.length
          ? [choice('chatgpt', '使用 ChatGPT 登录')]
          : []),
        ...(ai === 'claude' && !models.length
          ? [choice('claude-connection', '配置 Claude Code 连接')]
          : []),
        ...models.map((m) =>
          choice(
            'model=' + m.id,
            ai === 'claude' ? m.id + ' · ' + m.label : m.label,
            m.description ? m.id + ' · ' + m.description : m.id,
          ),
        ),
        ...(!models.length
          ? [
              choice(
                'login',
                isApiClient(ai) ? '输入 API Key 后刷新列表' : '登录后刷新列表',
              ),
              choice('refresh', '重新读取模型'),
            ]
          : []),
        ...(ai === 'openai' && models.length
          ? [choice('chatgpt', '使用 ChatGPT 登录')]
          : []),
        ...(ai === 'openai'
          ? [choice('other-chatgpt', '使用其他 ChatGPT 账号')]
          : []),
        ...(ai === 'openai' && models.length
          ? [choice('login', '改用 OpenAI API Key')]
          : []),
        ...(ai === 'claude' && models.length
          ? [choice('claude-connection', '更改 Claude Code 连接')]
          : []),
        ...(models.length ? [choice('refresh', '重新读取模型')] : []),
        choice('manual', '手动输入模型 ID'),
        ...(initial
          ? [choice('offline', '仅用本地检查'), choice('cancel', '取消初始化')]
          : [choice('back', '返回连接菜单')]),
      ];
      const label = '选择 ' + toolNames[ai] + ' 模型';
      const selection =
        isApiClient(ai) && models.length
          ? await searchableMenu(
              label + '（可输入服务商或模型名搜索）',
              choices,
            )
          : await menu(
              label,
              choices,
              current ? 'model=' + current : undefined,
            );
      if (selection === 'refresh') continue;
      if (selection === 'chatgpt' || selection === 'other-chatgpt') {
        await chatgptLogin(selection === 'other-chatgpt');
        current = undefined;
        continue;
      }
      if (selection === 'claude-connection') {
        await chooseClaudeConnection();
        current = undefined;
        continue;
      }
      if (selection === 'login') {
        await login(ai);
        continue;
      }
      if (selection === 'manual')
        return { model: await question('输入模型 ID') };
      return selection.startsWith('model=')
        ? { model: selection.slice(6) }
        : { action: selection };
    }
  };
  const review = async (ai, scope, request, { initial = false } = {}) => {
    if (values.offline) return null;
    credentials.restore(ai);
    if (initial && tty && ai === 'claude') await chooseClaudeConnection();
    let model = selectedModel(ai);
    if (initial && tty && !values.model) {
      const selection = await chooseModel(ai, model, { initial: true });
      if (selection.action === 'offline') return null;
      if (selection.action === 'cancel')
        throw Object.assign(Error('已取消'), { name: 'ExitPromptError' });
      model = selection.model;
    }
    for (;;) {
      try {
        const result = await progress(
          '连接 ' + toolNames[ai] + ' 并读取项目',
          () =>
            credentials.run(ai, () =>
              connect(root, ai, { scope, request, model }),
            ),
        );
        credentials.verified(ai);
        if (result.model) sessionModels.set(ai, result.model);
        panel(
          '扫描完成 · ' +
            toolNames[ai] +
            (result.model ? ' / ' + result.model : ''),
          [result.summary, ...result.findings],
        );
        return { ...result, ai };
      } catch (error) {
        if (!tty) throw error;
        panel(
          error.code === 'SCAN_FORMAT' ? '扫描结果无法读取' : '连接未完成',
          [error.message],
        );
        const action = await menu('接下来怎么做？', [
          ...(error.code === 'SCAN_TIMEOUT'
            ? [choice('switch', '换一个工具继续')]
            : []),
          ...(ai === 'openai' &&
          ['AUTH_REQUIRED', 'AUTH_INVALID'].includes(error.code)
            ? [choice('chatgpt', '使用 ChatGPT 登录')]
            : []),
          ...(ai === 'claude'
            ? [choice('claude-connection', '更改 Claude Code 连接')]
            : []),
          choice('model', '选择其他模型'),
          ...(error.code === 'SCAN_TIMEOUT'
            ? []
            : [choice('switch', '换一个工具继续')]),
          choice(
            'login',
            isApiClient(ai) ? '输入 API Key' : '登录 Claude Code',
          ),
          choice('retry', '重试连接'),
          choice('offline', '仅用本地检查'),
          choice('cancel', '取消'),
        ]);
        if (action === 'offline') return null;
        if (action === 'cancel')
          throw Object.assign(Error('已取消'), { name: 'ExitPromptError' });
        if (action === 'switch') {
          const nextAI = await menu('选择接下来使用的工具', [
            ...agents
              .filter((name) => name !== ai)
              .map((name) => choice(name, toolNames[name])),
            choice('back', '返回连接菜单'),
          ]);
          if (nextAI !== 'back') {
            const next = await chooseModel(
              nextAI,
              selectedModel(nextAI, false),
            );
            if (next.model) {
              ai = nextAI;
              model = next.model;
            }
          }
        }
        if (action === 'chatgpt') {
          await chatgptLogin();
          const next = await chooseModel(ai, undefined);
          if (next.model) model = next.model;
        }
        if (action === 'claude-connection') {
          await chooseClaudeConnection();
          const next = await chooseModel(ai, undefined);
          if (next.model) model = next.model;
        }
        if (action === 'model') {
          const next = await chooseModel(ai, model);
          if (next.model) model = next.model;
        }
        if (action === 'login') {
          await login(ai);
          const next = await chooseModel(ai, model);
          if (next.model) model = next.model;
        }
      }
    }
  };
  const prepareAsk = async (ai) => {
    credentials.restore(ai);
    if (ai === 'claude' && claudeCredential() && !credentials.isVerified(ai)) {
      try {
        await credentials.run(ai, () => modelCatalog(root, ai));
        credentials.verified(ai);
      } catch (error) {
        if (error.code === 'AUTH_INVALID') throw error;
      }
    }
    if (tty && isApiClient(ai) && !hasCredential(ai)) {
      const selection = await chooseModel(ai, selectedModel(ai));
      if (!selection.model) return false;
      sessionModels.set(ai, selection.model);
    }
    return true;
  };
  const makeProposal = async (ai, options, acceptDraft) => {
    await credentials.run(ai, () =>
      propose(root, { ...options, ai }, question, acceptDraft),
    );
    credentials.verified(ai);
  };
  const ask = async (request) => {
    const startingAI = values.ai ?? snapshot(root).ai;
    if (!startingAI) throw Error('请运行 aipart init 重新选择工具。');
    let ai = startingAI;
    let stages = values.stages;
    if (tty && !request && !values.resume)
      request = await question('希望项目遵循哪条规则？');
    if (!stages && tty && !values.resume) {
      const scope = validateScope(root, values.scope ?? '.');
      const scan = await review(ai, scope, request);
      ai = scan?.ai ?? ai;
      const ci = inspect(root, scope).ci;
      stages = (
        await multiple('规则在哪里生效？', [
          {
            ...choice('guide', stagesLabels.guide, '记录业务约定，供团队参考'),
            checked: !scan || scan.recommend.includes('guide'),
          },
          {
            ...choice('code', stagesLabels.code, '编辑或运行 lint 时反馈'),
            checked: scan?.recommend.includes('code'),
          },
          {
            ...choice('commit', stagesLabels.commit, '只检查本次暂存的文件'),
            checked: scan?.recommend.includes('commit'),
          },
          ...(ci.length
            ? [
                {
                  ...choice('ci', stagesLabels.ci, '接入项目已有流水线'),
                  checked: scan?.recommend.includes('ci'),
                },
              ]
            : []),
        ])
      ).join(',');
    }
    if (!(await prepareAsk(ai))) return;
    await makeProposal(
      ai,
      {
        model: selectedModel(ai, ai === startingAI),
        request,
        scope: values.scope ?? '.',
        stages: (stages || 'guide').split(',').map((s) => s.trim()),
        resume: values.resume,
      },
      tty || values.yes ? confirm : null,
    );
  };
  const select = async (name) => {
    const edits = switchClient(root, name, values.team);
    const files = changedFiles(edits);
    panel('切换工具', [toolNames[name], ...files]);
    if (!tty || (await confirm())) apply(root, edits);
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
  const dashboard = async () => {
    while (true) {
      const state = snapshot(root);
      const enabled = state.rules.filter((r) => r.enabled);
      heading(
        '项目控制台',
        (toolNames[state.ai] ?? '请选择工具') +
          '  ·  ' +
          enabled.length +
          '/' +
          state.rules.length +
          ' 条规则启用',
      );
      if (state.issues.length) panel('需要处理', state.issues);
      const action = await menu('下一步', [
        choice('view', '查看规则', '查看生效范围、校验方式和业务例外'),
        choice('add', '新增规则', '根据当前项目选择规则和校验位置'),
        choice('toggle', '启用或停用', '调整整条规则或其中一个执行阶段'),
        choice('switch', '切换工具', '使用另一款工具继续'),
        choice('draft', '继续草案', '恢复未完成的规则'),
        choice('quit', '退出'),
      ]);
      if (action === 'quit') return;
      try {
        if (action === 'add') await ask('');
        if (action === 'switch') await select(await chooseAgent(state.ai));
        if (action === 'draft') {
          const list = drafts(root);
          if (!list.length) panel('草案', ['暂无草案']);
          else {
            const resume = await menu('选择草案', [
              ...list.map((id) => choice(id, id)),
              choice('', '返回'),
            ]);
            if (resume && state.ai && (await prepareAsk(state.ai)))
              await makeProposal(
                state.ai,
                { resume, model: selectedModel(state.ai) },
                confirm,
              );
          }
        }
        if (action === 'view' || action === 'toggle') {
          const id = await menu('选择规则', [
            ...state.rules.map((r) =>
              choice(r.id, (r.enabled ? '●  ' : '○  ') + r.title, r.scope),
            ),
            choice('', '返回'),
          ]);
          if (!id) continue;
          const rule = state.rules.find((r) => r.id === id);
          if (action === 'view') {
            panel(rule.title, ruleDetails(rule));
            await menu('规则详情', [choice('back', '返回控制台')]);
          } else {
            const stage = await menu('选择执行阶段', [
              choice('all', '整条规则'),
              ...Object.keys(rule.stages).map((key) =>
                choice(key, stagesLabels[key]),
              ),
              choice('', '返回'),
            ]);
            if (!stage) continue;
            const key = stage === 'all' ? undefined : stage;
            const next = toggle(
              rule,
              key,
              !(key ? rule.stages[key] : rule.enabled),
            );
            if (await confirm()) apply(root, updateRule(root, next, rule));
          }
        }
      } catch (error) {
        if (
          error.name === 'ExitPromptError' ||
          error.name === 'AbortPromptError'
        )
          throw error;
        panel('操作未完成', [error.message]);
      }
    }
  };
  if (cmd === 'init') {
    if (tty)
      heading('项目设置', '选择工具  →  选择模型  →  检查项目  →  管理规则');
    const selected =
      read(root, manifest) === null ? undefined : snapshot(root).ai;
    const initialAI = values.ai ?? (await chooseAgent(selected));
    const docs = await chooseDocs();
    const initialEdits = init(root, initialAI, values.upgrade, docs);
    const scan = await review(initialAI, '.', '', { initial: true });
    const ai = scan?.ai ?? initialAI;
    const edits =
      ai === initialAI ? initialEdits : init(root, ai, values.upgrade, docs);
    if (scan?.model) edits.push(change(root, modelFile(ai), scan.model));
    if (selected && selected !== ai) {
      const personal = edits.find((e) => e.name === '@local/settings.json');
      if (personal) personal.after = json({ ai });
      else edits.push(change(root, '@local/settings.json', json({ ai })));
    }
    const env = inspect(root);
    console.log(
      '工程配置：' +
        ([...env.files, ...env.packages.map((p) => p.file), ...env.ci].join(
          ' ',
        ) || '未发现'),
    );
    const files = changedFiles(edits);
    if (edits.some((e) => e.before !== e.after)) {
      panel('将写入', files.length ? files : ['本机连接设置']);
      if (!tty || (await confirm())) apply(root, edits);
      else return;
    }
    credentials.flush();
    if (tty) return dashboard();
    const state = snapshot(root);
    panel('项目检查', [
      state.rules.filter((rule) => rule.enabled).length + ' 条规则启用',
      ...state.issues,
    ]);
    if (state.issues.length) process.exitCode = 1;
    return;
  }
  if (cmd === 'ask') return ask(args.join(' '));
  if (cmd === 'accept') return accept(root, args[0], confirm);
  if (cmd === 'ai' && args[0] === 'use') return select(args[1]);
  if (cmd === 'check') {
    if (read(root, manifest) === null) {
      const status =
        read(root, 'AGENTS.md') === null ? '未接入' : '已有项目指引，尚未接入';
      console.log(
        values.json
          ? JSON.stringify({ initialized: false, status })
          : status + '，请运行 aipart init',
      );
      return;
    }
    const state = snapshot(root);
    if (values.json) {
      console.log(JSON.stringify(state, null, 2));
      if (state.issues.length) process.exitCode = 1;
      return;
    }
    if (tty) return dashboard();
    console.log(
      '当前 ' +
        state.ai +
        ' · 项目推荐 ' +
        state.defaultAI +
        ' · 模板 ' +
        state.template +
        ' · 启用 ' +
        state.rules.filter((r) => r.enabled).length +
        ' 条 · CI ' +
        (state.ci.join(', ') || '未发现'),
    );
    for (const rule of state.rules)
      console.log(
        rule.id,
        rule.enabled ? '开' : '关',
        rule.title,
        JSON.stringify(rule.stages),
      );
    for (const issue of state.issues) console.error(issue);
    if (state.issues.length) process.exitCode = 1;
    return;
  }
  if (cmd === 'enable' || cmd === 'disable') {
    const item = rules(root).find((r) => r.id === args[0]);
    if (!item) throw Error('没有这个规则');
    const next = toggle(item, args[1], cmd === 'enable');
    apply(root, updateRule(root, next, item));
    return;
  }
  throw Error('未知命令：' + [cmd, ...args].join(' '));
}
main().catch((e) => {
  if (e.name === 'ExitPromptError' || e.name === 'AbortPromptError') return;
  console.error(e.message);
  process.exitCode = 1;
});
