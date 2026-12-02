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
  notify,
  suspend,
  stagesLabels,
  ruleDetails,
  useShell,
  currentShell,
} from '../lib/ui.js';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { apply, change, json, read, recover } from '../lib/files.js';
import { agents, findRoot, init, manifest } from '../lib/project.js';
import { snapshot, rules, saveRule, stageNames } from '../lib/rules.js';
import {
  runTask,
  switchClient,
  taskRoute,
} from '../lib/session.js';
import {
  databaseName,
  dataPrefix,
  localPrefix,
  renameDatabase,
} from '../lib/storage.js';
import { modelCatalog, signIn } from '../lib/client.js';
import {
  defaultDocs,
  docNames,
  optionalDocs,
  requiredPaths,
} from '../lib/docs.js';
import {
  isApiClient,
  apiKeyName,
  useApiKey,
  useChatGPT,
  hasCredential,
} from '../lib/api-client.js';
import { signInWithChatGPT } from '../lib/chatgpt-auth.js';
import {
  configureClaude,
  claudeCredential,
  claudeGateway,
} from '../lib/claude-connection.js';
import { credentialSession } from '../lib/credential-session.js';

const toolNames = {
  openai: 'OpenAI',
  claude: 'Claude Code',
  deepseek: 'DeepSeek',
};
const statusLabels = {
  landed: '已落地',
  pending: '待落地',
  failed: '落地失败',
};
const levelLabels = { warn: '提醒', error: '阻断', false: '关闭' };
const accessLabels = {
  confirm: '写文件和执行命令前询问',
  full: '完整权限，不再询问',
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
const cancel = () => Object.assign(Error('已取消'), { name: 'ExitPromptError' });
const stopped = (error) =>
  error.name === 'ExitPromptError' || error.name === 'AbortPromptError';
const authError = (error) =>
  ['AUTH_INVALID', 'AUTH_REQUIRED', 'KEY_MISSING'].includes(error.code);
// 走服务地址的 Claude 不提供 claude auth login，避免改动用户本机的登录状态。
const offersLogin = (ai) => isApiClient(ai) || !claudeGateway();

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
function setLevel(item, stage, level) {
  const next = structuredClone(item);
  if (stage) {
    if (!stageNames.includes(stage)) throw Error('没有这个执行阶段：' + stage);
    if (![false, 'warn', 'error'].includes(level)) throw Error('级别只能是 warn、error 或 off');
    next.stages[stage] = level;
  } else next.enabled = level !== false;
  next.status = 'pending';
  delete next.error;
  return next;
}
function stagesSummary(rule) {
  if (rule.enabled === false) return '已停用';
  return stageNames
    .map(
      (stage) =>
        stagesLabels[stage] + '：' + levelLabels[rule.stages[stage] ?? false],
    )
    .join(' · ');
}
function stageLines(rule) {
  if (rule.enabled === false) return ['已停用，项目里对应的检查已撤掉'];
  return stageNames.map(
    (stage) =>
      stagesLabels[stage] +
      ' · ' +
      (levelLabels[rule.stages[stage] ?? false] === '关闭'
        ? '不拦截'
        : levelLabels[rule.stages[stage] ?? false]) +
      (rule.notes?.[stage] ? '：' + rule.notes[stage] : ''),
  );
}
async function adjustStages(rule) {
  const stages = { ...rule.stages };
  for (const stage of stageNames) {
    const current = stages[stage] || 'off';
    const picked = await menu(
      stagesLabels[stage] +
        '（当前' +
        levelLabels[stages[stage] ?? false] +
        (rule.notes?.[stage] ? '，' + rule.notes[stage] : '') +
        '）',
      [
        choice('warn', '提醒'),
        choice('error', '阻断'),
        choice('off', '不拦截'),
      ],
      current,
    );
    if (picked === 'off') delete stages[stage];
    else stages[stage] = picked;
  }
  return stages;
}
function receiptLines(receipt) {
  return [
    ...receipt.rules.map(
      (rule) =>
        (rule.status === 'landed' ? '● ' : '○ ') +
        rule.title +
        ' · ' +
        stagesSummary(rule),
    ),
    ...(receipt.files.length ? ['改动 · ' + receipt.files.join('、')] : []),
    ...(receipt.archive ? ['项目档案已更新'] : []),
    ...receipt.unfinished.map((item) => '未完成 · ' + item),
  ];
}
const toolVerbs = {
  list_files: '列出',
  read_file: '读取',
  search: '搜索',
  Read: '读取',
  Glob: '查找',
  Grep: '搜索',
  LS: '列出',
  WebFetch: '访问',
  WebSearch: '搜索网页',
  TodoWrite: '更新计划',
  Task: '子任务',
};
const writeTools = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const commandTools = new Set(['Bash', 'BashOutput']);
function printEvent(event) {
  if (event.type === 'phase')
    notify(
      '\n' +
        (event.skipped ? '✓ ' : '▸ ') +
        '第 ' +
        (event.index + 1) +
        '/' +
        event.total +
        ' 步 · ' +
        event.label +
        (event.skipped ? '（上次已完成）' : ''),
    );
  if (event.type === 'tool') {
    const target = String(event.path ?? event.query ?? '').slice(0, 160);
    const name = toolVerbs[event.name] ?? event.name;
    if (writeTools.has(event.name)) notify('  ◆ 写入 ' + target);
    else if (commandTools.has(event.name)) notify('  ◆ 执行 ' + target);
    else notify('  ◇ ' + name + ' ' + target);
  }
  if (event.type === 'write') notify('  ◆ 写入 ' + event.path);
  if (event.type === 'command') notify('  ◆ 执行 ' + event.command);
  if (event.type === 'done' && event.lines.length)
    for (const line of event.lines) notify('  ✓ ' + line);
  if (event.type === 'retry')
    notify('  ↺ 回执需要修正：' + event.reason);
}
function diffSummary(action) {
  const lines = (text) => (text ? text.split('\n').length : 0);
  return action.before === null
    ? '新建文件，' + lines(action.after) + ' 行'
    : '原文件 ' + lines(action.before) + ' 行 → ' + lines(action.after) + ' 行';
}

async function main() {
  const {
    values,
    positionals: [first, ...args],
  } = parseArgs({
    allowPositionals: true,
    options: {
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
    },
  });
  if (values.version) return console.log('0.1.0');
  if (values.help)
    return console.log(
      [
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
      ].join('\n'),
    );
  const root = findRoot(process.cwd());
  if (renameDatabase(root))
    console.error('项目数据已从 .aipart.sqlite 改名为 .aipart，请一并提交。');
  const credentials = credentialSession(root);
  const fullScreen =
    tty &&
    !values.plain &&
    !values.json &&
    !values.yes &&
    process.env.AIPART_PLAIN !== '1' &&
    process.env.TERM !== 'dumb' &&
    !['recover', 'enable', 'disable'].includes(first);
  if (fullScreen) {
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
    const { createScreenShell } = await import('../lib/ui/screen.js');
    useShell(
      await createScreenShell({
        project: path.basename(root),
        branch,
        noSplash: process.env.AIPART_NO_SPLASH === '1',
        noAnimation: process.env.AIPART_NO_ANIMATION === '1' || 'CI' in process.env,
      }),
    );
  }
  if (first === 'recover') return recover(root);
  let cmd = first;
  if (!cmd)
    cmd = tty && read(root, manifest) === null ? 'init' : 'check';

  const confirm = () => values.yes || approve('保存以上改动？');
  const sessionModels = new Map();
  const modelFile = (ai) => '@local/model-' + ai + '.txt';
  const selectedModel = (ai) =>
    sessionModels.get(ai) ??
    values.model ??
    read(root, modelFile(ai)) ??
    undefined;
  const login = async (ai) => {
    try {
      if (isApiClient(ai)) {
        const key = await secret('输入 ' + toolNames[ai] + ' API Key');
        useApiKey(ai, key);
        credentials.changed(ai);
      } else {
        await suspend(() => signIn(root, ai));
        credentials.localClaude();
      }
    } catch (error) {
      if (stopped(error)) throw error;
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
        if (stopped(error)) throw error;
        panel('Claude Code 配置未完成', [error.message]);
      }
    }
  };
  const chatgptLogin = async (newAccount = false) => {
    try {
      useChatGPT(
        await suspend(() => signInWithChatGPT({
          newAccount,
          show: (url) => {
            panel('等待 ChatGPT 授权', [
              '请在浏览器完成登录。如果浏览器没有打开，请访问下方链接。',
              url,
            ]);
          },
        })),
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
              ...(offersLogin(ai)
                ? [
                    choice(
                      'login',
                      isApiClient(ai) ? '输入 API Key 后刷新列表' : '登录后刷新列表',
                    ),
                  ]
                : []),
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
        ...(ai === 'claude' && initial
          ? [choice('default-model', '使用 Claude Code 当前的默认模型')]
          : []),
        ...(initial
          ? [choice('offline', '仅建立本地骨架'), choice('cancel', '取消初始化')]
          : [choice('back', '返回')]),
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
      if (selection === 'default-model') return { model: undefined };
      return selection.startsWith('model=')
        ? { model: selection.slice(6) }
        : { action: selection };
    }
  };
  const prepareAI = async (ai, { initial = false } = {}) => {
    credentials.restore(ai);
    let model = selectedModel(ai);
    if (!tty) return { ai, model };
    if (initial) {
      if (ai === 'claude') await chooseClaudeConnection();
      const selection = await chooseModel(ai, model, { initial: true });
      if (selection.action === 'cancel') throw cancel();
      if (selection.action === 'offline') return null;
      return { ai, model: selection.model ?? model };
    }
    if (isApiClient(ai) && !hasCredential(ai)) {
      const selection = await chooseModel(ai, model);
      if (selection.action) return null;
      model = selection.model;
    }
    if (ai === 'claude' && claudeCredential() && !credentials.isVerified(ai)) {
      try {
        await credentials.run(ai, () => modelCatalog(root, ai));
        credentials.verified(ai);
      } catch (error) {
        if (error.code === 'AUTH_INVALID') throw error;
      }
    }
    return { ai, model };
  };
  const toolConfirm = async (action) => {
    if (!tty) return false;
    if (action.type === 'write')
      panel('写入 ' + action.path, [diffSummary(action)]);
    else panel('执行命令', [action.command]);
    const answer = await menu('允许这个操作？', [
      choice('yes', '允许'),
      choice('always', '本次全部允许'),
      choice('no', '拒绝'),
    ]);
    return answer === 'always' ? 'always' : answer === 'yes';
  };
  const toolAsk = async ({ question: text, context, options }) => {
    panel('AI 需要你确认', [text, ...(context ? [context] : [])]);
    if (!options.length)
      return question('你的回答（直接回车让 AI 自己决定）', {
        optional: true,
      });
    const picked = await menu('选择一个答案', [
      ...options.map((item, index) =>
        choice(String(index), item.label, item.description || undefined),
      ),
      choice('custom', '自己输入'),
      choice('skip', '让 AI 自己决定'),
    ]);
    if (picked === 'skip') return '';
    if (picked === 'custom')
      return question('你的回答', { optional: true });
    const item = options[Number(picked)];
    return item.label + (item.description ? '（' + item.description + '）' : '');
  };
  const accessFile = '@local/access.json';
  const savedAccess = () => {
    const value = JSON.parse(read(root, accessFile) ?? '{}').mode;
    return value === 'full' ? 'full' : value === 'confirm' ? 'confirm' : null;
  };
  const chooseAccess = async ({ ask = false } = {}) => {
    if (values['full-access']) return 'full';
    const saved = savedAccess();
    if (!tty) return saved ?? 'confirm';
    if (saved && !ask) return saved;
    panel('AI 的操作权限', [
      'AI 会在项目里改文件、安装依赖、运行检查。',
      '完整权限下不再逐项询问，适合在 Git 管理的项目里使用，改动可以用 git diff 查看和撤回。',
    ]);
    const mode = await menu(
      '选择 AI 的操作权限',
      [
        choice('confirm', '逐项确认', accessLabels.confirm),
        choice('full', '完整权限', accessLabels.full),
      ],
      saved ?? 'confirm',
    );
    apply(root, [change(root, accessFile, json({ mode }))]);
    return mode;
  };
  const attempt = async (ai, type, description, { initial = false } = {}) => {
    if (!tty && !values.yes)
      throw Error('非交互环境请加 --yes 确认 AI 的改动');
    for (;;) {
      let prepared;
      try {
        prepared = await prepareAI(ai, { initial });
      } catch (error) {
        if (!tty) throw error;
        panel('连接未完成', [error.message]);
        const next = await menu('接下来怎么做？', [
          ...(offersLogin(ai) ? [choice('login', '重新登录或输入 Key')] : []),
          ...(ai === 'openai'
            ? [choice('chatgpt', '使用 ChatGPT 登录')]
            : []),
          ...(ai === 'claude'
            ? [choice('claude-connection', '更改 Claude Code 连接')]
            : []),
          choice('cancel', '取消'),
        ]);
        if (next === 'login') await login(ai);
        else if (next === 'chatgpt') await chatgptLogin();
        else if (next === 'claude-connection') await chooseClaudeConnection();
        else return null;
        continue;
      }
      if (!prepared) return null;
      const access = await chooseAccess({ ask: initial });
      const route = taskRoute(ai);
      currentShell().status?.(
        toolNames[ai] +
          (prepared.model ? ' · ' + prepared.model : '') +
          ' · ' +
          (access === 'full' ? '完整权限' : '逐项确认'),
      );
      panel('交给 ' + toolNames[ai], [
        route === 'claude-cli'
          ? '使用本机 Claude Code 在后台执行，过程显示在下方。'
          : '通过 API 执行，过程显示在下方。',
        route === 'claude-cli' && access !== 'full'
          ? '逐项确认模式下，后台的 Claude Code 可以改文件，执行命令会被拒绝。需要安装依赖或运行检查时，请改用完整权限。'
          : accessLabels[access],
      ]);
      const decide = async (rule) => {
        panel('AI 的方案 · ' + rule.title, [
          rule.content,
          ...(rule.decisions ? ['决定 · ' + rule.decisions] : []),
          ...(rule.exceptions ? ['例外 · ' + rule.exceptions] : []),
          ...stageLines(rule),
        ]);
        if (!tty || values.yes) return rule.stages;
        const action = await menu('拦截位置怎么定？', [
          choice('accept', '按 AI 的建议落实'),
          choice('adjust', '调整后落实', '逐个设置编写、提交、CI 的级别'),
          choice('cancel', '放弃', '项目文件还没有改动'),
        ]);
        if (action === 'cancel') return null;
        return action === 'adjust' ? adjustStages(rule) : rule.stages;
      };
      try {
        const result = await credentials.run(ai, () =>
          runTask(root, {
            ai,
            model: prepared.model,
            type,
            description,
            access,
            confirm: toolConfirm,
            askUser: tty && !values.yes ? toolAsk : undefined,
            onEvent: printEvent,
            decide,
          }),
        );
        credentials.verified(ai);
        if (result.model) sessionModels.set(ai, result.model);
        if (typeof result.model === 'string' && !values.model)
          apply(root, [change(root, modelFile(ai), result.model)]);
        if (result.cancelled) {
          panel('已放弃', ['没有改动项目文件，也没有保存规则。']);
          return null;
        }
        panel('全部完成', receiptLines(result.receipt));
        for (const rule of result.receipt.rules)
          if (rule.status !== 'landed')
            panel(rule.title + ' · ' + statusLabels[rule.status], [
              ...(rule.error ? [rule.error] : []),
              '处理好之后在控制台选择「对齐」，或运行 aipart sync。',
            ]);
        return result;
      } catch (error) {
        if (!tty) throw error;
        panel('任务未完成', [
          error.message,
          ...(authError(error)
            ? []
            : ['AI 已经改过的文件保留在工作区，重试时 AI 会在此基础上继续。']),
        ]);
        const credentialChoices = [
          ...(offersLogin(ai)
            ? [choice('login', isApiClient(ai) ? '重新输入 API Key' : '重新登录')]
            : []),
          ...(ai === 'openai'
            ? [choice('chatgpt', '使用 ChatGPT 登录')]
            : []),
          ...(ai === 'claude'
            ? [choice('claude-connection', '更改 Claude Code 连接')]
            : []),
        ];
        const action = await menu('接下来怎么做？', [
          ...(authError(error) ? credentialChoices : []),
          choice('retry', '重试'),
          choice('model', '选择其他模型'),
          ...(authError(error) ? [] : credentialChoices),
          choice('cancel', '取消'),
        ]);
        if (action === 'cancel') {
          panel('已取消', [
            '已经完成的步骤保留。下次运行同样的任务会从没完成的那一步继续。',
          ]);
          return null;
        }
        if (action === 'login') await login(ai);
        if (action === 'chatgpt') await chatgptLogin();
        if (action === 'claude-connection') await chooseClaudeConnection();
        if (action === 'model') {
          const selection = await chooseModel(ai, prepared.model);
          if (selection.model) sessionModels.set(ai, selection.model);
        }
      }
    }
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
  const openDashboard = () => dashboard();
  const select = async (name) => {
    const edits = switchClient(root, name, values.team);
    panel('切换工具', [toolNames[name], ...changedFiles(edits)]);
    if (!tty || (await confirm())) apply(root, edits);
  };
  const sync = async (ai) => {
    const name = ai ?? snapshot(root).ai;
    if (!agents.includes(name)) throw Error('请运行 aipart init 重新选择工具。');
    await attempt(name, 'reconcile');
  };
  const land = async (id) => {
    const name = values.ai ?? snapshot(root).ai;
    if (!agents.includes(name)) throw Error('请运行 aipart init 重新选择工具。');
    await attempt(name, 'land', id);
  };
  const ask = async (request) => {
    const ai = values.ai ?? snapshot(root).ai;
    if (!agents.includes(ai)) throw Error('请运行 aipart init 重新选择工具。');
    let text = request;
    if (!text && tty) text = await question('希望项目遵循哪条约定？');
    if (!text?.trim()) throw Error('约定不能为空');
    return attempt(ai, 'rule', text.trim());
  };
  async function dashboard() {
    for (;;) {
      const state = snapshot(root);
      const enabled = state.rules.filter((rule) => rule.enabled);
      currentShell().clearSteps?.();
      currentShell().status?.(
        (toolNames[state.ai] ?? '未选择工具') +
          ' · ' +
          (savedAccess() === 'full' ? '完整权限' : '逐项确认') +
          ' · ' +
          enabled.length +
          '/' +
          state.rules.length +
          ' 启用' +
          (state.issues.length ? ' · ' + state.issues.length + ' 项需要处理' : ''),
      );
      heading(
        '项目控制台',
        (toolNames[state.ai] ?? '请选择工具') +
          '  ·  ' +
          enabled.length +
          '/' +
          state.rules.length +
          ' 条规则启用' +
          (state.archive.state === 'stale' ? '  ·  档案已过期' : ''),
      );
      if (state.issues.length) panel('需要处理', state.issues);
      const actions = [
        choice('view', '查看规则', '约定、拦截位置和落地记录'),
        choice('add', '新增规则', '用一句话描述约定，交给 AI 落实'),
        choice('toggle', '启用或停用', '调整整条规则或其中一个执行阶段'),
        ...(state.issues.length
          ? [choice('sync', '对齐', '让 AI 核对项目并处理待落地的规则')]
          : []),
        choice('switch', '切换工具', '使用另一款工具继续'),
        choice(
          'access',
          'AI 权限',
          '当前：' + accessLabels[savedAccess() ?? 'confirm'],
        ),
        choice('quit', '退出'),
      ];
      const action = await menu('下一步', actions);
      if (action === 'quit') return;
      try {
        if (action === 'add') await ask('');
        if (action === 'switch') await select(await chooseAgent(state.ai));
        if (action === 'sync') await sync();
        if (action === 'access') await chooseAccess({ ask: true });
        if (action === 'view' || action === 'toggle') {
          const id = await menu('选择规则', [
            ...state.rules.map((rule) =>
              choice(
                rule.id,
                (rule.enabled ? '●  ' : '○  ') +
                  rule.title +
                  (rule.status === 'landed'
                    ? ''
                    : ' · ' + statusLabels[rule.status]),
                rule.scope === '.' ? undefined : '范围 ' + rule.scope,
              ),
            ),
            choice('', '返回'),
          ]);
          if (!id) continue;
          const rule = state.rules.find((item) => item.id === id);
          if (action === 'view') {
            panel(rule.title, ruleDetails(rule));
            await menu('规则详情', [choice('back', '返回控制台')]);
          } else {
            const stage = await menu('选择要调整的范围', [
              choice(
                'all',
                rule.enabled ? '停用整条规则' : '启用整条规则',
              ),
              ...stageNames.map((key) =>
                choice(
                  key,
                  stagesLabels[key] +
                    ' · 当前' +
                    levelLabels[rule.stages[key] ?? false],
                ),
              ),
              choice('', '返回'),
            ]);
            if (!stage) continue;
            let next;
            if (stage === 'all') next = setLevel(rule, undefined, rule.enabled ? false : 'warn');
            else {
              const level = await menu(
                '选择 ' + stagesLabels[stage] + ' 的级别',
                [
                  choice('warn', '提醒'),
                  choice('error', '阻断'),
                  choice('off', '关闭'),
                ],
                rule.stages[stage] || 'off',
              );
              const value = level === 'off' ? false : level;
              if ((rule.stages[stage] ?? false) === value) {
                panel('没有变化', [stagesLabels[stage] + ' 已经是' + levelLabels[value]]);
                continue;
              }
              next = setLevel(rule, stage, value);
            }
            apply(root, [saveRule(root, next, rule)]);
            panel('已保存', [
              rule.title + ' · ' + (next.enabled ? stagesSummary(next) : '已停用'),
              '接下来让 AI 修改项目里对应的检查。',
            ]);
            if (state.ai) await land(next.id);
            else panel('待落地', ['选择工具后运行 aipart sync 让 AI 落实。']);
          }
        }
      } catch (error) {
        if (stopped(error)) throw error;
        panel('操作未完成', [error.message]);
      }
    }
  }

  if (cmd === 'init') {
    if (tty)
      heading('项目设置', '选择工具  →  描述项目  →  选择文档  →  AI 落实');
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
      panel('已完成本地骨架', [
        '没有调用 AI。之后可以运行 aipart sync 完成档案和规则。',
      ]);
      return;
    }
    const result = await attempt(ai, 'init', description, { initial: true });
    if (!result) return;
    credentials.flush();
    if (tty) return openDashboard();
    return;
  }
  if (cmd === 'ask') return ask(args.join(' '));
  if (cmd === 'sync') return sync(values.ai);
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
      if (values.json) process.exitCode = 1;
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
        ' · 档案 ' +
        (state.archive.state === 'stale'
          ? '已过期'
          : state.archive.state === 'missing'
            ? '未建立'
            : '正常') +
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
    return;
  }
  if (cmd === 'enable' || cmd === 'disable') {
    const item = rules(root).find((rule) => rule.id === args[0]);
    if (!item) throw Error('没有这个规则');
    const next = setLevel(
      item,
      args[1],
      cmd === 'enable'
        ? args[2] === 'off'
          ? false
          : (args[2] ?? 'warn')
        : false,
    );
    apply(root, [saveRule(root, next, item)]);
    notify('已保存：' + item.title + '，状态为待落地。');
    if (values.yes || tty) return land(item.id);
    notify('运行 aipart sync 让 AI 落实，或在命令后加 --yes 立即落实。');
    return;
  }
  throw Error('未知命令：' + [cmd, ...args].join(' '));
}
main()
  .catch((e) => {
    if (stopped(e)) return;
    process.exitCode = 1;
    return e;
  })
  .then((error) => {
    currentShell().close?.();
    if (error instanceof Error) console.error(error.message);
  });
