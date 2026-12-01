import { claudeCredential, configuredClaudeModels } from './claude-connection.js';
import { fetchWithProxy } from './network-proxy.js';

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
  const connection = claudeCredential();
  if (!connection) throw Error('请先配置 Claude 的服务地址和 Key。');
  if (!model) {
    model = (await configuredClaudeModels())?.[0]?.id;
    if (!model) throw Error('Claude 服务没有返回可用模型，请手动输入模型 ID。');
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
      throw Object.assign(Error('Claude 服务响应超时，可以重试。'), {
        code: 'SCAN_TIMEOUT',
      });
    throw Error('无法连接 Claude 服务，请检查服务地址、网络和代理设置。');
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
    throw Error('Claude 网关报告凭据已被禁用，请在网关端启用或更换凭据。');
  if (response.status === 401)
    throw Object.assign(Error('Claude 服务拒绝了当前 Key，请检查后重新输入。'), {
      code: 'AUTH_INVALID',
    });
  if (response.status === 403)
    throw Object.assign(Error('Claude 服务拒绝访问，请检查 Key 的权限。'), {
      code: 'AUTH_REQUIRED',
    });
  if (response.status === 429)
    throw Error('Claude 服务当前受额度或速率限制。');
  if (
    response.status === 404 ||
    /model.*(?:not found|not exist|not available|not supported)|unknown model/i.test(
      message,
    )
  )
    throw Object.assign(Error('Claude 服务不支持所选模型，请换一个模型。'), {
      code: 'MODEL_UNAVAILABLE',
    });
  if (!response.ok)
    throw Error(
      'Claude 服务请求失败（HTTP ' +
        response.status +
        '）' +
        (message ? '：' + message.slice(0, 200) : '。'),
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
