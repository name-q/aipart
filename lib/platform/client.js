// Platform 客户端：与模型连接完全分开，只依赖平台公开契约。
// - 每个请求带独立的请求编号（X-Trace-Id），出错时展示给用户排查。
// - 终端只用 Bearer 访问令牌，不读写网页 Cookie。
// - 访问令牌过期时自动续期一次；授权已撤销时清除本机授权。
import { randomBytes } from 'node:crypto';
import { fetchWithProxy } from '../ai/network-proxy.js';

const defaultTimeoutMs = 10000;

export class PlatformError extends Error {
  constructor({ kind, code = null, message, status = null, requestId = null, body = null }) {
    super(message);
    this.name = 'PlatformError';
    // offline：网络不通或超时；business：平台返回了结构化错误；protocol：响应无法识别
    this.kind = kind;
    this.code = code;
    this.status = status;
    this.requestId = requestId;
    this.body = body;
  }
}

export const invalid = () => new PlatformError({ kind: 'protocol', message: 'unexpected' });
export const newRequestId = () => 'cli-' + randomBytes(8).toString('hex');

// 发起一次请求。`token` 为访问令牌（可选）；`raw` 为真时成功响应按字节返回（用于下载制品）。
export async function call(
  baseUrl,
  path,
  { method = 'GET', body, token, signal, headers: extra, raw = false, timeoutMs = defaultTimeoutMs } = {},
) {
  const requestId = newRequestId();
  const headers = { Accept: raw ? '*/*' : 'application/json', ...extra, 'X-Trace-Id': requestId };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (token) headers.Authorization = 'Bearer ' + token;
  const timeout = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetchWithProxy(baseUrl + path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      redirect: 'error',
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    });
  } catch (cause) {
    if (signal?.aborted) throw cause;
    throw new PlatformError({ kind: 'offline', message: 'unreachable', requestId });
  }
  const echoed = response.headers.get('x-trace-id') ?? requestId;
  if (response.status === 204) return { status: 204, data: null, requestId: echoed };
  if (raw && response.ok) {
    const data = Buffer.from(await response.arrayBuffer());
    return { status: response.status, data, requestId: echoed };
  }
  const data = await response.json().catch((error) => {
    if (signal?.aborted) throw error;
    if (response.ok && !(error instanceof SyntaxError))
      throw new PlatformError({ kind: 'offline', message: 'unreachable', requestId: echoed });
    return null;
  });
  if (response.ok) return { status: response.status, data, requestId: echoed };
  if (data && typeof data.code === 'string')
    throw new PlatformError({
      kind: 'business',
      code: data.code,
      message: typeof data.msg === 'string' ? data.msg : data.code,
      status: response.status,
      requestId: data.request_id ?? echoed,
      body: data,
    });
  // 没有结构化错误体：多为网关在平台不可用时返回的 502/503/504
  throw new PlatformError({
    kind: response.status >= 500 ? 'offline' : 'protocol',
    message: 'unexpected',
    status: response.status,
    requestId: echoed,
  });
}

export const revokedCodes = ['SESSION_REVOKED'];
export const reloginCodes = ['SESSION_REVOKED', 'SESSION_EXPIRED', 'UNAUTHENTICATED', 'INVALID_GRANT', 'NOT_MEMBER'];
