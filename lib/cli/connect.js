// 连接 AI：登录、配置 Claude 连接、选择模型，以及任务开始前的准备。
import { isApiClient, useApiKey, useChatGPT, hasCredential } from '../ai/api-client.js';
import { signInWithChatGPT } from '../auth/chatgpt-auth.js';
import {
  configureClaude,
  claudeCredential,
  claudeGateway,
} from '../ai/claude-connection.js';
import { modelCatalog, signIn } from '../ai/client.js';
import { read } from '../project/files.js';
import {
  menu,
  searchableMenu,
  secret,
  question,
  panel,
  progress,
  suspend,
  tty,
} from '../ui/index.js';
import { toolNames } from './format.js';
import { cancel, choice, stopped } from './prompts.js';

export const modelFile = (ai) => '@local/model-' + ai + '.txt';

// 走服务地址的 Claude 不提供 claude auth login，避免改动用户本机的登录状态。
export const offersLogin = (ai) => isApiClient(ai) || !claudeGateway();

export function createConnect({ root, values, credentials, sessionModels }) {
  const selectedModel = (ai) =>
    sessionModels.get(ai) ?? values.model ?? read(root, modelFile(ai)) ?? undefined;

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
        await suspend(() =>
          signInWithChatGPT({
            newAccount,
            show: (url) => {
              panel('等待 ChatGPT 授权', [
                '请在浏览器完成登录。如果浏览器没有打开，请访问下方链接。',
                url,
              ]);
            },
          }),
        ),
      );
      credentials.changed('openai');
      credentials.verified('openai');
      panel('ChatGPT 已连接', ['正在从 OpenAI 读取此账号的模型列表。']);
    } catch (error) {
      panel('ChatGPT 登录未完成', [error.message]);
    }
  };

  // 连接相关的菜单项，出错菜单和模型菜单共用。
  const credentialChoices = (ai, loginLabel) => [
    ...(offersLogin(ai) ? [choice('login', loginLabel)] : []),
    ...(ai === 'openai' ? [choice('chatgpt', '使用 ChatGPT 登录')] : []),
    ...(ai === 'claude'
      ? [choice('claude-connection', '更改 Claude Code 连接')]
      : []),
  ];

  // 处理 credentialChoices 里选中的一项；不是连接相关的选项时返回 false。
  const handleCredential = async (ai, action) => {
    if (action === 'login') await login(ai);
    else if (action === 'chatgpt') await chatgptLogin();
    else if (action === 'other-chatgpt') await chatgptLogin(true);
    else if (action === 'claude-connection') await chooseClaudeConnection();
    else return false;
    return true;
  };

  const modelChoices = (ai, models, initial) => {
    const has = models.length > 0;
    return [
      ...(ai === 'openai' && !has ? [choice('chatgpt', '使用 ChatGPT 登录')] : []),
      ...(ai === 'claude' && !has
        ? [choice('claude-connection', '配置 Claude Code 连接')]
        : []),
      ...models.map((m) =>
        choice(
          'model=' + m.id,
          ai === 'claude' ? m.id + ' · ' + m.label : m.label,
          m.description ? m.id + ' · ' + m.description : m.id,
        ),
      ),
      ...(!has && offersLogin(ai)
        ? [
            choice(
              'login',
              isApiClient(ai) ? '输入 API Key 后刷新列表' : '登录后刷新列表',
            ),
          ]
        : []),
      ...(!has ? [choice('refresh', '重新读取模型')] : []),
      ...(ai === 'openai' && has ? [choice('chatgpt', '使用 ChatGPT 登录')] : []),
      ...(ai === 'openai' ? [choice('other-chatgpt', '使用其他 ChatGPT 账号')] : []),
      ...(ai === 'openai' && has ? [choice('login', '改用 OpenAI API Key')] : []),
      ...(ai === 'claude' && has
        ? [choice('claude-connection', '更改 Claude Code 连接')]
        : []),
      ...(has ? [choice('refresh', '重新读取模型')] : []),
      choice('manual', '手动输入模型 ID'),
      ...(ai === 'claude' && initial
        ? [choice('default-model', '使用 Claude Code 当前的默认模型')]
        : []),
      ...(initial
        ? [choice('offline', '仅建立本地骨架'), choice('cancel', '取消初始化')]
        : [choice('back', '返回')]),
    ];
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
          catalogError?.message ?? '请确认客户端已安装并登录，或输入已知的模型 ID。',
        ]);
      const choices = modelChoices(ai, models, initial);
      const label = '选择 ' + toolNames[ai] + ' 模型';
      const selection =
        isApiClient(ai) && models.length
          ? await searchableMenu(label + '（可输入服务商或模型名搜索）', choices)
          : await menu(label, choices, current ? 'model=' + current : undefined);
      if (selection === 'refresh') continue;
      if (await handleCredential(ai, selection)) {
        if (selection !== 'login') current = undefined;
        continue;
      }
      if (selection === 'manual') return { model: await question('输入模型 ID') };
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

  return { chooseModel, credentialChoices, handleCredential, prepareAI };
}
