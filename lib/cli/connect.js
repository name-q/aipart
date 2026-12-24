// 连接 AI：登录、配置 Claude 连接、选择模型，以及任务开始前的准备。
import { apiReply, isApiClient, useApiKey, useChatGPT, hasCredential } from '../ai/api-client.js';
import { anthropicTurn } from '../ai/anthropic-client.js';
import { signInWithChatGPT } from '../auth/chatgpt-auth.js';
import {
  configureClaude,
  claudeCredential,
  claudeGateway,
} from '../ai/claude-connection.js';
import { modelCatalog, signIn, verifyLocalClaude } from '../ai/client.js';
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
  clear,
} from '../ui/index.js';
import { toolNames } from './format.js';
import { authError, cancel, choice, stopped } from './prompts.js';
import { t } from '../i18n/index.js';

export const modelFile = (ai) => '@local/model-' + ai + '.txt';

// 走服务地址的 Claude 不提供 claude auth login，避免改动用户本机的登录状态。
export const offersLogin = (ai) => isApiClient(ai) || !claudeGateway();

export function createConnect({ root, values, credentials, sessionModels }) {
  const selectedModel = (ai) =>
    sessionModels.get(ai) ?? values.model ?? read(root, modelFile(ai)) ?? undefined;

  const login = async (ai) => {
    try {
      if (isApiClient(ai)) {
        const key = await secret(t('cli.connect.enterKey', { tool: toolNames[ai] }));
        useApiKey(ai, key);
        credentials.changed(ai);
      } else {
        await suspend(() => signIn(root, ai));
        credentials.localClaude();
      }
    } catch (error) {
      if (stopped(error)) throw error;
      panel(t('cli.connect.authFailed'), [error.message], 'err');
    }
  };

  const chooseClaudeConnection = async () => {
    for (;;) {
      const mode = await menu(t('cli.connect.claudeMode'), [
        ...(claudeCredential()
          ? [choice('current', t('cli.connect.keepSaved'))]
          : []),
        choice('local', t('cli.connect.local')),
        choice('official', t('cli.connect.official')),
        choice('gateway', t('cli.connect.gateway')),
      ]);
      if (mode === 'current') return;
      if (mode === 'local') {
        credentials.localClaude();
        return;
      }
      try {
        const base =
          mode === 'gateway'
            ? (await question(t('cli.connect.gatewayUrl'))).trim()
            : undefined;
        const header =
          mode === 'gateway'
            ? await menu(t('cli.connect.gatewayAuth'), [
                choice('bearer', 'Bearer Token', 'Authorization: Bearer'),
                choice('api-key', 'API Key', 'x-api-key'),
              ])
            : 'api-key';
        const key = await secret(t('cli.connect.enterClaudeKey'));
        configureClaude({ base, key, header });
        credentials.changed('claude');
        return;
      } catch (error) {
        if (stopped(error)) throw error;
        panel(t('cli.connect.claudeFailed'), [error.message], 'err');
      }
    }
  };

  const chatgptLogin = async (newAccount = false) => {
    try {
      // 登录只需要浏览器，不占用终端，所以留在界面里等，不退出全屏。
      // 链接放在等待面板里，浏览器没打开时可以复制；登录完成后连同面板一起清掉。
      useChatGPT(
        await progress(t('cli.connect.waitChatgptShort'), () =>
          signInWithChatGPT({
            newAccount,
            show: (url) => {
              panel(t('cli.connect.waitChatgpt'), [t('cli.connect.browserHint'), url]);
            },
          }),
        ),
      );
      credentials.changed('openai');
      credentials.verified('openai');
      // 登录完成后清掉等待授权时的链接和提示，画面只留结果。
      clear();
      panel(t('cli.connect.chatgptConnected'), [], 'ok');
    } catch (error) {
      if (stopped(error)) throw error;
      panel(t('cli.connect.chatgptFailed'), [error.message], 'err');
    }
  };

  // 连接相关的菜单项，出错菜单和模型菜单共用。
  const credentialChoices = (ai, loginLabel) => [
    ...(offersLogin(ai) ? [choice('login', loginLabel)] : []),
    ...(ai === 'openai' ? [choice('chatgpt', t('cli.connect.useChatgpt'))] : []),
    ...(ai === 'claude'
      ? [choice('claude-connection', t('cli.connect.changeClaude'))]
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
      ...(ai === 'openai' && !has ? [choice('chatgpt', t('cli.connect.useChatgpt'))] : []),
      ...(ai === 'claude' && !has
        ? [choice('claude-connection', t('cli.connect.setupClaude'))]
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
              isApiClient(ai) ? t('cli.connect.keyThenRefresh') : t('cli.connect.loginThenRefresh'),
            ),
          ]
        : []),
      ...(!has ? [choice('refresh', t('cli.connect.refresh'))] : []),
      ...(ai === 'openai' && has ? [choice('chatgpt', t('cli.connect.useChatgpt'))] : []),
      ...(ai === 'openai' ? [choice('other-chatgpt', t('cli.connect.otherChatgpt'))] : []),
      ...(ai === 'openai' && has ? [choice('login', t('cli.connect.useOpenaiKey'))] : []),
      ...(ai === 'claude' && has
        ? [choice('claude-connection', t('cli.connect.changeClaude'))]
        : []),
      ...(has ? [choice('refresh', t('cli.connect.refresh'))] : []),
      choice('manual', t('cli.connect.manual')),
      ...(ai === 'claude' && initial
        ? [choice('default-model', t('cli.connect.defaultModel'))]
        : []),
      ...(initial
        ? [
            choice('offline', t('cli.connect.offline')),
            choice('cancel', t('cli.connect.cancelInit')),
          ]
        : [choice('back', t('cli.common.back'))]),
    ];
  };

  // 兼容只提供推理接口的网关。手填模型先用不含项目内容的请求验证。
  const verifyManual = async (ai, model) => {
    const messages = [{ role: 'user', content: 'Reply with {"ok":true} only.' }];
    const reply = await progress(t('cli.connect.verifying'), () => credentials.run(ai, () =>
      isApiClient(ai) ? apiReply(ai, model, messages) : anthropicTurn(model, messages, []),
    ));
    if (!reply.text?.trim()) throw Error(t('cli.attempt.connectFailed'));
    credentials.verified(ai);
  };

  const chooseModel = async (ai, current, { initial = false, verify = false } = {}) => {
    let reuse = verify;
    for (;;) {
      let models = [];
      let catalogError;
      const local = ai === 'claude' && !claudeGateway();
      try {
        if (verify && local) {
          await progress(t('cli.connect.verifying'), () => verifyLocalClaude(root));
          credentials.verified(ai);
          return { model: current };
        }
        models = await progress(t('cli.connect.loadingModels', { tool: toolNames[ai] }), () =>
          credentials.run(ai, () => modelCatalog(root, ai)),
        );
        if (models.length) credentials.verified(ai);
        if (reuse && models.some((m) => m.id === current)) return { model: current };
      } catch (error) {
        if (stopped(error)) throw error;
        catalogError = error;
      }
      reuse = false;
      const manual = !verify || (!local && !(catalogError && authError(catalogError)));
      const choices = modelChoices(ai, models, initial).filter((item) => manual || item.value !== 'manual');
      const label = t('cli.connect.chooseModel', { tool: toolNames[ai] });
      // 没有模型时，原因只显示在这次菜单里，选完就消失，不留在页面上
      const reason = models.length
        ? ''
        : '\n' +
          t('cli.connect.noModels') +
          '：' +
          (catalogError?.message ?? t('cli.connect.noModelsHint'));
      const selection =
        isApiClient(ai) && models.length
          ? await searchableMenu(label + t('cli.connect.searchHint'), choices)
          : await menu(label + reason, choices, current ? 'model=' + current : undefined);
      if (selection === 'refresh') continue;
      if (await handleCredential(ai, selection)) {
        if (selection !== 'login') current = undefined;
        continue;
      }
      if (selection === 'manual') {
        const model = (await question(t('cli.connect.enterModel'))).trim();
        if (verify && !models.some((m) => m.id === model)) {
          try {
            await verifyManual(ai, model);
          } catch (error) {
            if (stopped(error)) throw error;
            panel(t('cli.attempt.connectFailed'), [error.message], 'err');
            continue;
          }
        }
        return { model };
      }
      if (selection === 'default-model') return { model: undefined };
      return selection.startsWith('model=')
        ? { model: selection.slice(6) }
        : { action: selection };
    }
  };

  const prepareAI = async (ai, { initial = false, verify = false } = {}) => {
    credentials.restore(ai);
    let model = selectedModel(ai);
    if (verify) {
      const selection = await chooseModel(ai, model, { verify: true });
      return selection.action ? null : { ai, model: selection.model };
    }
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

  return { chooseModel, credentialChoices, handleCredential, prepareAI, selectedModel };
}
