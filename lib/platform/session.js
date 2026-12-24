// 终端会话：浏览器授权（原生客户端授权码 + PKCE，回调本机回环地址）、兑换、续期、退出。
// - 会话摘要（账号、组织、有效期、存放方式）写在个人目录，不含凭据。
// - 访问令牌与续期材料只进系统安全存储；不可用时只留在当前进程，不回退到明文文件。
// - 浏览器确认后，终端完成兑换并读取当前主体、核对组织后才算已连接。
import { createHash, randomBytes } from 'node:crypto';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { callbackPage } from '../auth/callback-page.js';
import { t } from '../i18n/index.js';
import { call, PlatformError, reloginCodes, revokedCodes } from './client.js';
import { platformHome, readJson, removeJson, writeJson } from './files.js';
import { secureStore } from './secure-store.js';
import { cliProtocol, sameTarget, SettingsError } from './settings.js';

const sessionFile = 'session.json';
const callbackPath = '/callback';
// 本机最多等待 10 分钟，平台请求更早过期时以平台为准
const maxWaitMs = 10 * 60 * 1000;
const random = (bytes = 32) => randomBytes(bytes).toString('base64url');
const challengeOf = (verifier) => createHash('sha256').update(verifier).digest('base64url');

export const readSession = () => readJson(sessionFile);
const saveSession = (session) => writeJson(sessionFile, session);

const accessKey = (grantId) => grantId + '.access';
const refreshKey = (grantId) => grantId + '.refresh';

// 清除本机授权：凭据与会话摘要。
export function clearSession(session = readSession()) {
  if (session?.grant_id) {
    secureStore.delete(accessKey(session.grant_id));
    secureStore.delete(refreshKey(session.grant_id));
  }
  if (readSession()?.grant_id === session?.grant_id) removeJson(sessionFile);
}

// 会话的凭据是否还在（安全存储，或本进程内存）。
export const hasCredentials = (session) =>
  Boolean(session?.grant_id && secureStore.get(refreshKey(session.grant_id)));

function storeTokens(tokens) {
  const a = secureStore.set(accessKey(tokens.grant_id), tokens.access_token);
  const r = secureStore.set(refreshKey(tokens.grant_id), tokens.refresh_token);
  return a === 'secure' && r === 'secure' ? 'secure' : 'memory';
}

export function openBrowser(url) {
  const [cmd, ...args] =
    process.platform === 'darwin'
      ? ['open']
      : process.platform === 'win32'
        ? ['rundll32.exe', 'url.dll,FileProtocolHandler']
        : ['xdg-open'];
  const child = spawn(cmd, [...args, url], { stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}

// 本机回调：只接受本次请求的 state、单个 code，或明确的拒绝。
async function loopback(state) {
  let resolve;
  let reject;
  const result = new Promise((accept, fail) => {
    resolve = accept;
    reject = fail;
  });
  let settled = false;
  const finish = (fn, value) => {
    if (settled) return false;
    settled = true;
    fn(value);
    return true;
  };
  const server = createServer((req, res) => {
    let address;
    try {
      address = new URL(req.url ?? '/', 'http://127.0.0.1');
    } catch {
      res.writeHead(400).end();
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Referrer-Policy', 'no-referrer');
    if (req.method !== 'GET' || address.pathname !== callbackPath) {
      res.writeHead(404).end();
      return;
    }
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; img-src data:");
    const page = (ok, title, detail, status = 200) =>
      res
        .writeHead(status)
        .end(
          callbackPage({
            ok,
            title,
            detail,
            badge: ok ? t('platform.callback.badge') : t('platform.callback.notAuthorized'),
            footer: t('platform.callback.footer'),
          }),
        );
    const q = address.searchParams;
    if (q.getAll('state').length !== 1 || q.get('state') !== state) {
      page(false, t('platform.callback.mismatchTitle'), t('platform.callback.mismatchDetail'), 400);
      return;
    }
    if (settled) {
      // 重复回调：不再兑换，不产生第二份会话
      page(false, t('platform.callback.usedTitle'), t('platform.callback.usedDetail'), 400);
      return;
    }
    if (q.has('error')) {
      page(false, t('platform.callback.deniedTitle'), t('platform.callback.deniedDetail'));
      finish(reject, new SettingsError('denied'));
      return;
    }
    const code = q.get('code');
    if (q.getAll('code').length !== 1 || !code || !/^[\w-]{20,200}$/.test(code)) {
      page(false, t('platform.callback.invalidTitle'), t('platform.callback.invalidDetail'), 400);
      return;
    }
    page(true, t('platform.callback.successTitle'), t('platform.callback.successDetail'));
    finish(resolve, code);
  });
  await new Promise((done, fail) => {
    server.once('error', fail);
    server.listen(0, '127.0.0.1', done);
  });
  return {
    redirectUri: 'http://127.0.0.1:' + server.address().port + callbackPath,
    result,
    abort: (error) => finish(reject, error),
    close: () => server.close(),
  };
}

// 兼容性检查：协议范围、实例与发行方是否与设置一致。
export async function checkCompatibility(settings) {
  const { data } = await call(settings.instance.url, '/api/v1/connect/meta');
  const protocol = data?.protocol;
  if (!protocol || cliProtocol < protocol.min || cliProtocol > protocol.max)
    throw new SettingsError('protocol', { min: protocol?.min ?? '?', max: protocol?.max ?? '?', cli: cliProtocol });
  if (data.instance_id !== settings.instance.id || data.issuer !== settings.auth.issuer)
    throw new SettingsError('targetChanged');
  return data;
}

// 读取当前主体并核对与设置一致。
async function verify(settings, token) {
  const { data } = await call(settings.instance.url, '/api/v1/me', { token });
  if (data?.session?.kind !== 'device' || data.current_org?.org_id !== settings.org.id)
    throw new SettingsError('orgMismatch');
  return data;
}

function summary(settings, tokens, me, storage) {
  return {
    target: {
      instance: settings.instance,
      org: settings.org,
      auth: { issuer: settings.auth.issuer, client_id: settings.auth.client_id },
    },
    grant_id: tokens.grant_id,
    user: me ? { id: me.user.id, display_name: me.user.display_name } : null,
    org: me ? { id: me.current_org.org_id, name: me.current_org.org_name, role_label: me.current_org.role_label } : null,
    access_level: me?.session.access_level ?? null,
    actions: me?.actions ?? [],
    access_expires_at: tokens.access_expires_at,
    session_expires_at: tokens.session_expires_at,
    storage,
    authorized_at: new Date().toISOString(),
    verified_at: me ? new Date().toISOString() : null,
  };
}

// 浏览器授权。`onWaiting` 在打开浏览器后调用，用于展示目标与剩余时间。
export async function login(settings, { onWaiting, open = openBrowser, signal } = {}) {
  await checkCompatibility(settings);
  const state = random(24);
  const verifier = random(48);
  const server = await loopback(state);
  let requestId;
  const cancelRemote = () =>
    requestId
      ? call(settings.instance.url, `/api/v1/device/authorize/${requestId}/cancel`, {
          method: 'POST',
          body: { state },
        }).catch(() => {})
      : Promise.resolve();
  try {
    const { data } = await call(settings.instance.url, '/api/v1/device/authorize', {
      method: 'POST',
      body: {
        client_id: settings.auth.client_id,
        org_id: settings.org.id,
        device_name: (os.hostname() || 'aipart CLI').slice(0, 64),
        redirect_uri: server.redirectUri,
        code_challenge: challengeOf(verifier),
        code_challenge_method: 'S256',
        state,
        protocol: cliProtocol,
      },
    });
    requestId = data.request_id;
    const deadline = Math.min(Date.parse(data.expires_at), Date.now() + maxWaitMs);
    const timer = setTimeout(() => server.abort(new SettingsError('timeout')), Math.max(0, deadline - Date.now()));
    timer.unref?.();
    const onAbort = () => server.abort(new SettingsError('cancelled'));
    signal?.addEventListener('abort', onAbort, { once: true });
    open(data.verification_uri);
    onWaiting?.({ url: data.verification_uri, expiresAt: new Date(deadline), reopen: () => open(data.verification_uri) });

    let code;
    try {
      code = await server.result;
    } catch (error) {
      if (error.code === 'timeout' || error.code === 'cancelled') await cancelRemote();
      throw error;
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }

    const { data: tokens } = await call(settings.instance.url, '/api/v1/device/token', {
      method: 'POST',
      body: {
        grant_type: 'authorization_code',
        client_id: settings.auth.client_id,
        code,
        code_verifier: verifier,
        redirect_uri: server.redirectUri,
      },
    });
    // 新授权替换本机旧会话（同一目标的旧授权在线撤销）
    const previous = readSession();
    if (previous && previous.grant_id !== tokens.grant_id) await logout().catch(() => {});
    const storage = storeTokens(tokens);
    let me = null;
    let verifyError = null;
    try {
      me = await verify(settings, tokens.access_token);
    } catch (error) {
      verifyError = error;
    }
    saveSession(summary(settings, tokens, me, storage));
    // 主体或组织不一致：不保留这份授权
    if (verifyError instanceof SettingsError) {
      await logout().catch(() => clearSession());
      throw verifyError;
    }
    return { session: readSession(), verifyError };
  } finally {
    server.close();
  }
}

// 用访问令牌调用平台；访问令牌过期时续期一次。授权失效时清除本机授权。
export async function authorized(settings, path, options = {}) {
  return withAccess(settings, (token) => call(settings.instance.url, path, { ...options, token }));
}

// 需要核对身份后再操作时，整个请求组使用同一份终端授权。
export async function withAccess(settings, request) {
  const session = readSession();
  if (!session) throw new SettingsError('notLoggedIn');
  if (!sameTarget(settings, session.target)) throw new SettingsError('targetChanged');
  const access = secureStore.get(accessKey(session.grant_id));
  if (!hasCredentials(session)) {
    clearSession(session);
    throw new SettingsError(session.storage === 'memory' ? 'memoryLost' : 'notLoggedIn');
  }
  const expired = !access || Date.parse(session.access_expires_at) - Date.now() < 30000;
  const token = expired ? await refresh(settings, session, access) : access;
  try {
    return await request(token);
  } catch (error) {
    if (error instanceof PlatformError && ['SESSION_EXPIRED', 'UNAUTHENTICATED'].includes(error.code) && !expired)
      return request(await refresh(settings, session, token));
    if (error instanceof PlatformError && reloginCodes.includes(error.code)) clearSession(session);
    throw error;
  }
}

// 续期材料只能兑换一次。桥接和控制台可能在不同进程同时续期，等待者直接复用新令牌。
async function refresh(settings, session, previous) {
  const lock = path.join(platformHome(), 'refresh.lock');
  const deadline = Date.now() + 15000;
  for (;;) {
    try {
      fs.mkdirSync(lock, { mode: 0o700 });
      break;
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      const stat = fs.statSync(lock, { throwIfNoEntry: false });
      if (stat && Date.now() - stat.mtimeMs > 90000) {
        // 上次续期时进程异常退出。
        try {
          fs.rmdirSync(lock);
        } catch (err) {
          if (err.code !== 'ENOENT') throw err;
        }
      }
      if (Date.now() >= deadline) throw new PlatformError({ kind: 'offline', message: 'timeout' });
      await wait(100);
    }
  }
  try {
    const current = readSession();
    if (current?.grant_id !== session.grant_id) throw new SettingsError('targetChanged');
    const access = secureStore.get(accessKey(current.grant_id));
    if (access && access !== previous) return access;
    return await rotateTokens(settings, current);
  } finally {
    fs.rmdirSync(lock);
  }
}

async function rotateTokens(settings, session) {
  const refreshToken = secureStore.get(refreshKey(session.grant_id));
  try {
    const { data } = await call(settings.instance.url, '/api/v1/device/token', {
      method: 'POST',
      body: { grant_type: 'refresh_token', client_id: settings.auth.client_id, refresh_token: refreshToken },
    });
    if (readSession()?.grant_id !== session.grant_id) throw new SettingsError('targetChanged');
    const storage = storeTokens(data);
    saveSession({
      ...session,
      access_expires_at: data.access_expires_at,
      session_expires_at: data.session_expires_at,
      storage,
    });
    return data.access_token;
  } catch (error) {
    if (error instanceof PlatformError && reloginCodes.includes(error.code)) clearSession(session);
    throw error;
  }
}

// 在线核对当前主体，更新最近确认时间。
export async function refreshIdentity(settings) {
  const { data } = await authorized(settings, '/api/v1/me');
  if (data.current_org?.org_id !== settings.org.id) {
    clearSession();
    throw new SettingsError('orgMismatch');
  }
  const session = readSession();
  const next = {
    ...session,
    user: { id: data.user.id, display_name: data.user.display_name },
    org: { id: data.current_org.org_id, name: data.current_org.org_name, role_label: data.current_org.role_label },
    access_level: data.session.access_level,
    actions: data.actions,
    verified_at: new Date().toISOString(),
  };
  saveSession(next);
  return next;
}

// 退出：先尝试在线撤销；断网时只清除本机授权，并如实告知远端未确认撤销。
export async function logout({ settings } = {}) {
  const session = readSession();
  if (!session) return { remote: 'none' };
  const access = hasCredentials(session) ? secureStore.get(accessKey(session.grant_id)) : null;
  let remote = 'unknown';
  if (access) {
    const base = (settings ?? session.target).instance.url;
    try {
      await call(base, '/api/v1/device/logout', { method: 'POST', token: access });
      remote = 'revoked';
    } catch (error) {
      // 已撤销或已过期：远端本来就已失效；其他错误（含断网）无法确认远端撤销
      if (error instanceof PlatformError && (revokedCodes.includes(error.code) || error.code === 'SESSION_EXPIRED'))
        remote = 'already';
    }
  }
  clearSession(session);
  return { remote };
}
