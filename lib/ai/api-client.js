import { openAIBase } from '../auth/chatgpt-auth.js';
import { readResponsesStream, responseText } from './responses-stream.js';
import { t } from '../i18n/index.js';

const providers = {
  openai: {
    name: 'OpenAI',
    key: 'OPENAI_API_KEY',
    base: 'OPENAI_BASE_URL',
    url: openAIBase,
    route: '/responses',
  },
  deepseek: {
    name: 'DeepSeek',
    key: 'DEEPSEEK_API_KEY',
    base: 'DEEPSEEK_BASE_URL',
    url: 'https://api.deepseek.com/v1',
    route: '/chat/completions',
  },
};
const sessionKeys = new Map();
let chatgpt;
export const isApiClient = (name) => Object.hasOwn(providers, name);
export const apiKeyName = (name) => providers[name].key;

function apiBase(name, value) {
  const provider = providers[name];
  let url;
  try {
    url = new URL(value ?? (process.env[provider.base] || provider.url));
  } catch {
    throw Error(t('ai.api.invalidBase', { env: provider.base }));
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error(t('ai.api.insecureBase', { env: provider.base }));
  return url.href.replace(/\/+$/, '');
}

export function useApiKey(name, key, base) {
  const token = key.trim();
  if (!token || /[\s\p{Cc}]/u.test(token)) throw Error(t('ai.api.keyInvalid'));
  sessionKeys.set(name, {
    kind: 'api-key',
    key: token,
    base: apiBase(name, base),
  });
  if (name === 'openai') chatgpt = undefined;
}

export function apiCredential(name) {
  if (usesChatGPT(name)) return { kind: 'chatgpt', ...chatgpt };
  return sessionKeys.get(name);
}

export function clearApiCredential(name) {
  sessionKeys.delete(name);
  if (name === 'openai') chatgpt = undefined;
}

export function useChatGPT(connection) {
  chatgpt = connection;
}
const usesChatGPT = (name) => name === 'openai' && Boolean(chatgpt);
export function hasCredential(name) {
  return usesChatGPT(name)
    ? chatgpt.expiresAt > Date.now()
    : Boolean(
        (
          sessionKeys.get(name)?.key ?? process.env[providers[name].key]
        )?.trim(),
      );
}
async function call(name, path, body) {
  const provider = providers[name];
  const subscription = usesChatGPT(name);
  const key = subscription
    ? hasCredential(name)
      ? chatgpt.accessToken
      : undefined
    : (sessionKeys.get(name)?.key ?? process.env[provider.key])?.trim();
  if (!key)
    throw Object.assign(
      Error(
        name === 'openai'
          ? t('ai.api.openaiKeyMissing')
          : t('ai.api.keyMissing', { env: provider.key }),
      ),
      { code: subscription ? 'AUTH_INVALID' : 'AUTH_REQUIRED' },
    );
  const base = subscription
    ? openAIBase
    : apiBase(name, sessionKeys.get(name)?.base);
  const url = new URL(base + path);
  let response;
  try {
    response = await fetch(url, {
      method: body ? 'POST' : 'GET',
      headers: {
        Authorization: 'Bearer ' + key,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(body ? 90000 : 12000),
      redirect: 'error',
    });
  } catch (error) {
    if (error.name === 'TimeoutError')
      throw Object.assign(
        Error(t('ai.api.timeout', { provider: provider.name })),
        { code: 'SCAN_TIMEOUT' },
      );
    throw Error(
      subscription
        ? t('ai.api.openaiUnreachable')
        : t('ai.api.unreachable', {
            provider: provider.name,
            env: provider.base,
          }),
    );
  }
  if (response.status === 401 || response.status === 403)
    throw Object.assign(
      Error(
        subscription
          ? t('ai.api.chatgptExpired')
          : t('ai.api.denied', { provider: provider.name }),
      ),
      { code: response.status === 401 ? 'AUTH_INVALID' : 'AUTH_REQUIRED' },
    );
  if (response.status === 429)
    throw Error(t('ai.api.rateLimited', { provider: provider.name }));
  if (body?.stream && response.ok)
    return readResponsesStream(response.body, { full: Boolean(body.tools) });
  const data = await response.json().catch(() => null);
  if (!response.ok) {
    if (
      data?.error?.code === 'model_not_found' ||
      (body &&
        /model.*not (?:found|exist|available)|invalid model/i.test(
          data?.error?.message ?? '',
        ))
    )
      throw Object.assign(
        Error(t('ai.api.modelUnsupported', { provider: provider.name })),
        { code: 'MODEL_UNAVAILABLE' },
      );
    throw Error(
      t('ai.api.httpFailed', {
        provider: provider.name,
        status: response.status,
      }),
    );
  }
  return data;
}

export async function apiModels(name) {
  const data = await call(name, '/models');
  if (usesChatGPT(name)) {
    if (!Array.isArray(data?.models))
      throw Error(t('ai.api.chatgptCatalogMissing'));
    return data.models
      .filter((m) => m?.visibility === 'list' && typeof m.slug === 'string')
      .map((m) => ({
        id: m.slug,
        label: typeof m.display_name === 'string' ? m.display_name : m.slug,
      }));
  }
  if (!Array.isArray(data?.data)) throw Error(t('ai.api.catalogMissing'));
  return data.data
    .filter(
      (m) =>
        typeof m?.id === 'string' &&
        !/(?:audio|realtime|embedding|image|transcrib|whisper|\btts\b|moderation|search)/i.test(
          m.id,
        ),
    )
    .sort(
      (a, b) =>
        (b.created ?? 0) - (a.created ?? 0) ||
        b.id.localeCompare(a.id, 'en', { numeric: true }),
    )
    .map((m) => ({ id: m.id, label: m.id }));
}

// 参数不是合法 JSON 时不中断任务，标记出来交给工具循环退回给模型重发。
const badArguments = Symbol.for('aipart.badArguments');
function parseArguments(value) {
  try {
    const args = typeof value === 'string' ? JSON.parse(value || '{}') : value;
    return args && typeof args === 'object' && !Array.isArray(args) ? args : {};
  } catch {
    return { [badArguments]: true };
  }
}

function responseInput(turns) {
  return turns.flatMap((turn) => {
    if (turn.role === 'tool')
      return [
        {
          type: 'function_call_output',
          call_id: turn.id,
          output: turn.content,
        },
      ];
    if (turn.role !== 'assistant')
      return [{ role: turn.role, content: turn.content }];
    return [
      ...(turn.content
        ? [{ role: 'assistant', content: turn.content }]
        : []),
      ...(turn.calls ?? []).map((call) => ({
        type: 'function_call',
        call_id: call.id,
        name: call.name,
        arguments: JSON.stringify(call.args ?? {}),
      })),
    ];
  });
}

function chatMessages(turns) {
  return turns.map((turn) => {
    if (turn.role === 'tool')
      return { role: 'tool', tool_call_id: turn.id, content: turn.content };
    if (turn.role !== 'assistant' || !turn.calls?.length)
      return { role: turn.role, content: turn.content };
    return {
      role: 'assistant',
      content: turn.content || null,
      tool_calls: turn.calls.map((call) => ({
        id: call.id,
        type: 'function',
        function: {
          name: call.name,
          arguments: JSON.stringify(call.args ?? {}),
        },
      })),
    };
  });
}

export async function apiTurn(name, model, turns, tools) {
  if (!model) {
    model = (await apiModels(name))[0]?.id;
    if (!model) throw Error(t('ai.api.noModel'));
  }
  const subscription = usesChatGPT(name);
  const responses = subscription || name === 'openai';
  const body = responses
    ? {
        model,
        input: responseInput(turns),
        tools: tools.map((tool) => ({
          type: 'function',
          name: tool.name,
          description: tool.description,
          parameters: tool.parameters,
        })),
        store: false,
        ...(subscription ? { stream: true } : {}),
      }
    : {
        model,
        messages: chatMessages(turns),
        tools: tools.map((tool) => ({
          type: 'function',
          function: {
            name: tool.name,
            description: tool.description,
            parameters: tool.parameters,
          },
        })),
        tool_choice: 'auto',
      };
  const data = await call(name, providers[name].route, body);
  if (responses) {
    const output = subscription ? data?.response : data;
    const items = Array.isArray(output?.output) ? output.output : [];
    return {
      model,
      text: subscription ? data?.text ?? '' : responseText(output),
      calls: items
        .filter((item) => item?.type === 'function_call')
        .map((item) => ({
          id: item.call_id ?? item.id,
          name: item.name,
          args: parseArguments(item.arguments),
        })),
    };
  }
  const message = data?.choices?.[0]?.message;
  return {
    model,
    text: typeof message?.content === 'string' ? message.content : '',
    calls: (Array.isArray(message?.tool_calls) ? message.tool_calls : []).map(
      (call) => ({
        id: call.id,
        name: call.function?.name,
        args: parseArguments(call.function?.arguments),
      }),
    ),
  };
}

export async function apiReply(name, model, messages) {
  if (!model) {
    model = (await apiModels(name))[0]?.id;
    if (!model) throw Error(t('ai.api.noModel'));
  }
  const subscription = usesChatGPT(name);
  const body = subscription
    ? { model, input: messages, store: false, stream: true }
    : name === 'openai'
      ? {
          model,
          input: messages,
          store: false,
          text: { format: { type: 'json_object' } },
          max_output_tokens: 4096,
        }
      : {
          model,
          messages,
          response_format: { type: 'json_object' },
          max_tokens: 4096,
        };
  const data = await call(name, providers[name].route, body);
  const text = subscription
    ? data
    : name === 'openai'
      ? responseText(data)
      : data?.choices?.[0]?.message?.content;
  if (!text?.trim())
    throw Error(t('ai.api.noText', { provider: providers[name].name }));
  return { model, text };
}
