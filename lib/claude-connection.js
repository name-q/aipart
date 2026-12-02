import { fetchWithProxy, proxyEnvironment } from './network-proxy.js';

const official = 'https://api.anthropic.com';
let connection;
// 选了服务地址后一直走接口；Key 失效只清掉 Key，不回退到本机 Claude Code。
let gateway;

const keyMissing = () =>
  Object.assign(
    Error('Claude 服务的 Key 已失效，请在「更改 Claude Code 连接」里重新输入。'),
    { code: 'KEY_MISSING' },
  );

export function configureClaude({ base, key, header = 'api-key' }) {
  const token = key.trim();
  if (!token || /[\s\p{Cc}]/u.test(token))
    throw Error('Claude API Key 格式无效。');
  if (!base && header !== 'api-key')
    throw Error('官方入口使用 Anthropic API Key。');
  let url;
  try {
    url = new URL(base?.trim() || official);
  } catch {
    throw Error('请输入有效的 Claude 服务地址。');
  }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (
    (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw Error(
      '请填写 HTTPS 服务地址，本地回环可用 HTTP。地址中应只有主机和路径。',
    );
  if (!['api-key', 'bearer'].includes(header))
    throw Error('Claude 认证方式无效。');
  const cleanPath = url.pathname
    .replace(/\/+$/, '')
    .replace(/\/v1(?:\/messages)?$/, '');
  const endpoint = url.origin + cleanPath;
  connection = { endpoint, header, token };
  gateway = { endpoint, header };
  return endpoint;
}

export function claudeGateway() {
  return gateway;
}

export function keepClaudeGateway({ base, header }) {
  connection = undefined;
  gateway = { endpoint: base, header };
}

export function revokeClaudeKey() {
  connection = undefined;
}

export function requireClaudeKey() {
  if (!connection) throw keyMissing();
  return claudeCredential();
}

export function claudeCredential() {
  if (!connection) return undefined;
  return {
    kind: 'claude',
    base: connection.endpoint,
    header: connection.header,
    key: connection.token,
  };
}

export function useLocalClaude() {
  connection = undefined;
  gateway = undefined;
}

export function claudeEnv() {
  if (!connection) {
    const env = process.env.ANTHROPIC_BASE_URL
      ? proxyEnvironment()
      : process.env;
    if (
      env.ANTHROPIC_BASE_URL &&
      (env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) &&
      env.CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY === undefined
    )
      return { ...env, CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY: '1' };
    return env;
  }
  const env = { ...proxyEnvironment() };
  for (const name of [
    'ANTHROPIC_API_KEY',
    'ANTHROPIC_AUTH_TOKEN',
    'ANTHROPIC_CUSTOM_HEADERS',
    'ANTHROPIC_PROFILE',
    'CLAUDE_CODE_OAUTH_TOKEN',
    'CLAUDE_CODE_USE_ANTHROPIC_AWS',
    'CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD',
    'CLAUDE_CODE_USE_BEDROCK',
    'CLAUDE_CODE_USE_FOUNDRY',
    'CLAUDE_CODE_USE_MANTLE',
    'CLAUDE_CODE_USE_VERTEX',
  ])
    delete env[name];
  return {
    ...env,
    CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST: '1',
    ANTHROPIC_BASE_URL: connection.endpoint,
    CLAUDE_CODE_ENABLE_GATEWAY_MODEL_DISCOVERY:
      connection.endpoint === official ? '0' : '1',
    [connection.header === 'bearer'
      ? 'ANTHROPIC_AUTH_TOKEN'
      : 'ANTHROPIC_API_KEY']: connection.token,
  };
}

export async function configuredClaudeModels() {
  const selected = connection;
  if (!selected) {
    if (gateway) throw keyMissing();
    return null;
  }
  const headers = {
    'anthropic-version': '2023-06-01',
    ...(selected.header === 'bearer'
      ? { Authorization: 'Bearer ' + selected.token }
      : { 'x-api-key': selected.token }),
  };
  const models = [];
  const cursors = new Set();
  const url = new URL(selected.endpoint + '/v1/models');
  url.searchParams.set('limit', '1000');
  for (;;) {
    let response;
    try {
      response = await fetchWithProxy(url, {
        headers,
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
      });
    } catch (error) {
      const code = error.cause?.code ?? error.code;
      if (error.name === 'TimeoutError' || code === 'UND_ERR_CONNECT_TIMEOUT')
        throw Error('连接 Claude 服务超时，请检查网络或代理后重试。');
      if (code === 'ENOTFOUND' || code === 'EAI_AGAIN')
        throw Error('无法解析 Claude 服务地址，请检查 DNS 或代理。');
      throw Error('无法连接 Claude 服务，请检查网关地址、网络和代理设置。');
    }
    if (response.status === 401 || response.status === 403)
      throw Object.assign(
        Error('Claude 服务拒绝访问，请检查 Key 和认证方式。'),
        { code: response.status === 401 ? 'AUTH_INVALID' : 'AUTH_REQUIRED' },
      );
    if (response.status === 404 || response.status === 405)
      throw Error('此 Claude 服务未提供模型列表，可以手动输入模型 ID。');
    if (!response.ok)
      throw Error('Claude 模型列表请求失败（HTTP ' + response.status + '）。');
    const data = await response.json().catch(() => null);
    if (!Array.isArray(data?.data))
      throw Error('Claude 服务未返回可读取的模型列表，可以手动输入模型 ID。');
    for (const entry of data.data) {
      if (typeof entry?.id !== 'string') continue;
      models.push({
        id: entry.id,
        label: entry.display_name,
        description: entry.description,
      });
    }
    const cursor = data.last_id;
    if (
      !data.has_more ||
      typeof cursor !== 'string' ||
      !cursor ||
      cursors.has(cursor)
    )
      return models;
    cursors.add(cursor);
    url.searchParams.set('after_id', cursor);
  }
}
