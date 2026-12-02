import { configuredClaudeModels, requireClaudeKey } from './claude-connection.js';
import { fetchWithProxy } from './network-proxy.js';
import { t } from '../i18n/index.js';

const disabled =
  /凭据(?:\s*#\d+)?\s*已被禁用|credential(?:\s*#\d+)?\s+(?:is|has been) disabled/i;

function messages(turns) {
  let system = '';
  const result = [];
  const push = (role, blocks) => {
    const last = result.at(-1);
    if (last?.role === role) last.content.push(...blocks);
    else result.push({ role, content: blocks });
  };
  for (const turn of turns) {
    if (turn.role === 'system') system += (system ? '\n\n' : '') + turn.content;
    else if (turn.role === 'tool')
      push('user', [
        { type: 'tool_result', tool_use_id: turn.id, content: turn.content },
      ]);
    else if (turn.role === 'assistant')
      push('assistant', [
        ...(turn.content || !turn.calls?.length
          ? [{ type: 'text', text: turn.content || '（没有内容）' }]
          : []),
        ...(turn.calls ?? []).map((call) => ({
          type: 'tool_use',
          id: call.id,
          name: call.name,
          input: call.args ?? {},
        })),
      ]);
    else push('user', [{ type: 'text', text: turn.content }]);
  }
  return { system, messages: result };
}

export async function anthropicTurn(model, turns, tools) {
  const connection = requireClaudeKey();
  if (!model) {
    model = (await configuredClaudeModels())?.[0]?.id;
    if (!model) throw Error(t('ai.claude.noModel'));
  }
  const body = {
    model,
    max_tokens: 8192,
    ...messages(turns),
    tools: tools.map((tool) => ({
      name: tool.name,
      description: tool.description,
      input_schema: tool.parameters,
    })),
  };
  if (!body.system) delete body.system;
  let response;
  try {
    response = await fetchWithProxy(new URL(connection.base + '/v1/messages'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'anthropic-version': '2023-06-01',
        ...(connection.header === 'bearer'
          ? { Authorization: 'Bearer ' + connection.key }
          : { 'x-api-key': connection.key }),
      },
      body: JSON.stringify(body),
      redirect: 'error',
      signal: AbortSignal.timeout(300000),
    });
  } catch (error) {
    if (error.name === 'TimeoutError')
      throw Object.assign(Error(t('ai.claude.timeout')), {
        code: 'SCAN_TIMEOUT',
      });
    throw Error(t('ai.claude.unreachable'));
  }
  const raw = await response.text();
  let data = null;
  try {
    data = JSON.parse(raw);
  } catch {
    // 非 JSON 回复按状态码处理
  }
  const message = data?.error?.message ?? '';
  if (disabled.test(raw))
    throw Error(t('ai.claude.credentialDisabled'));
  if (response.status === 401)
    throw Object.assign(Error(t('ai.claude.keyRejected')), {
      code: 'AUTH_INVALID',
    });
  if (response.status === 403)
    throw Object.assign(Error(t('ai.claude.forbidden')), {
      code: 'AUTH_REQUIRED',
    });
  if (response.status === 429)
    throw Error(t('ai.claude.rateLimited'));
  if (
    response.status === 404 ||
    /model.*(?:not found|not exist|not available|not supported)|unknown model/i.test(
      message,
    )
  )
    throw Object.assign(Error(t('ai.claude.modelUnsupported')), {
      code: 'MODEL_UNAVAILABLE',
    });
  if (!response.ok)
    throw Error(
      message
        ? t('ai.claude.httpFailedWith', {
            status: response.status,
            message: message.slice(0, 200),
          })
        : t('ai.claude.httpFailed', { status: response.status }),
    );
  const content = Array.isArray(data?.content) ? data.content : [];
  return {
    model,
    text: content
      .filter((block) => block?.type === 'text' && typeof block.text === 'string')
      .map((block) => block.text)
      .join(''),
    calls: content
      .filter((block) => block?.type === 'tool_use')
      .map((block) => ({
        id: block.id,
        name: block.name,
        args:
          block.input && typeof block.input === 'object' ? block.input : {},
      })),
  };
}
