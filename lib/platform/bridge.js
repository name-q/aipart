// 本机回环桥接服务：供 aipart Platform 网页发现、双向关联并触发本地脚手架/规则落地。
// 仅监听 127.0.0.1。默认端口专用于桥接，自定义端口只接管旧桥接。
import { randomUUID } from 'node:crypto';
import childProcess from 'node:child_process';
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { setTimeout as wait } from 'node:timers/promises';
import { applyPulledPack, executeScaffoldSteps } from './bundle.js';
import { readJson, writeJson } from './files.js';

const DEFAULT_PORT = 47821;
const bundledPath = path.join(path.dirname(fileURLToPath(import.meta.url)), 'bundled.json');

export function loadBundledPlatformUrl(env = process.env) {
  if (env.AIPART_PLATFORM_URL) return env.AIPART_PLATFORM_URL.replace(/\/+$/, '');
  if (fs.existsSync(bundledPath)) {
    try {
      const data = JSON.parse(fs.readFileSync(bundledPath, 'utf8'));
      if (typeof data?.platform_url === 'string' && data.platform_url.trim()) {
        return data.platform_url.trim().replace(/\/+$/, '');
      }
    } catch {
      // 忽略损坏的内置配置
    }
  }
  return null;
}

function bridgeConfigPath() {
  return path.join(process.env.AIPART_HOME || path.join(homedir(), '.aipart'), 'platform', 'bridge.json');
}

export function saveBridgeBinding(binding) {
  const file = bridgeConfigPath();
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.writeFileSync(file, JSON.stringify(binding, null, 2) + '\n', { mode: 0o600 });
  return binding;
}

export function readBridgeBinding() {
  const file = bridgeConfigPath();
  if (!fs.existsSync(file)) return null;
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

function isAllowedOrigin(origin) {
  if (!origin) return true;
  try {
    const u = new URL(origin);
    return ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname);
  } catch {
    return false;
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
      if (raw.length > 5 * 1024 * 1024) {
        reject(Error('请求体过大'));
        req.destroy();
      }
    });
    req.on('end', () => {
      if (!raw) return resolve({});
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(Error('JSON 格式无效'));
      }
    });
    req.on('error', reject);
  });
}

function sendJson(res, status, data, origin) {
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'access-control-allow-methods': 'GET,POST,OPTIONS',
    'access-control-allow-headers': 'content-type,authorization',
  };
  if (origin && isAllowedOrigin(origin)) headers['access-control-allow-origin'] = origin;
  res.writeHead(status, headers);
  res.end(JSON.stringify(data));
}

export function createBridgeServer({ workspace, onPair, onApply, onRule, releaseKey } = {}) {
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (req.method === 'POST' && req.url === '/_aipart/release') {
      if (origin || !releaseKey || req.headers['x-aipart-release'] !== releaseKey)
        return res.writeHead(403).end();
      // 先释放监听，再通知新终端；已接收的工作区请求仍能完成。
      server.close();
      return res.writeHead(204, { Connection: 'close' }).end();
    }
    if (origin && !isAllowedOrigin(origin)) {
      return sendJson(res, 403, { error: 'ORIGIN_FORBIDDEN' });
    }
    if (req.method === 'OPTIONS') return sendJson(res, 204, {}, origin);

    const url = new URL(req.url || '/', 'http://127.0.0.1');
    if (req.method === 'GET' && url.pathname === '/v1/health') {
      const binding = readBridgeBinding();
      return sendJson(
        res,
        200,
        {
          ok: true,
          service: 'aipart-bridge',
          workspace: workspace || process.cwd(),
          paired: Boolean(binding?.platform_url),
          platform_url: binding?.platform_url ?? loadBundledPlatformUrl(),
        },
        origin,
      );
    }

    if (req.method === 'POST' && url.pathname === '/v1/pair') {
      try {
        const body = await readBody(req);
        if (!body?.platform_url) return sendJson(res, 400, { error: 'MISSING_PLATFORM_URL' }, origin);
        const saved = saveBridgeBinding({
          platform_url: String(body.platform_url).replace(/\/+$/, ''),
          api_token: body.api_token ? String(body.api_token) : undefined,
          paired_at: new Date().toISOString(),
        });
        onPair?.(saved);
        return sendJson(res, 200, { ok: true, platform_url: saved.platform_url, paired_at: saved.paired_at }, origin);
      } catch (error) {
        return sendJson(res, 400, { error: error.message }, origin);
      }
    }

    if (req.method === 'POST' && url.pathname === '/v1/apply') {
      try {
        const body = await readBody(req);
        if (onApply) {
          const result = await onApply(body);
          return sendJson(res, 200, result, origin);
        }
        const targetWorkspace = body?.target_dir ? path.resolve(body.target_dir) : (workspace || process.cwd());
        let pack = body?.pack ?? null;
        if (!pack && body?.pack_id) {
          const binding = readBridgeBinding();
          const baseUrl = binding?.platform_url || loadBundledPlatformUrl();
          if (baseUrl) {
            const headers = {};
            if (binding?.api_token) headers.authorization = `Bearer ${binding.api_token}`;
            const remote = await fetch(`${baseUrl}/api/v1/store/${encodeURIComponent(body.pack_id)}`, { headers });
            if (remote.ok) {
              const payload = await remote.json().catch(() => ({}));
              pack = payload?.data ?? payload;
            }
          }
        }
        if (pack && typeof pack === 'object') {
          if (pack.kind !== 'scaffold' && path.resolve(targetWorkspace) !== path.resolve(workspace || process.cwd()))
            throw Error('请在目标项目的 aipart 终端中接收规则');
          const skipClone = body?.skip_clone !== undefined ? Boolean(body.skip_clone) : pack.kind === 'scaffold';
          const applied = await applyPulledPack(targetWorkspace, pack, {
            onRule,
            instance: readBridgeBinding()?.platform_url,
            targetDir: targetWorkspace,
            tag: body?.tag || body?.version_or_tag,
            answers: body?.answers ?? {},
            skipClone,
          });
          if (applied.kind === 'scaffold')
            applied.message = `已在本机工作区 ${applied.targetDir} 解包脚手架指引与配置（${applied.guidePath}）`;
          return sendJson(res, applied.queued ? 202 : 200, applied, origin);
        }
        if (body?.kind === 'scaffold' && body?.scaffold && body?.target_dir) {
          const result = executeScaffoldSteps(body.scaffold, {
            targetDir: path.resolve(body.target_dir),
            tag: body.tag,
            answers: body.answers ?? {},
            skipClone: Boolean(body.skip_clone),
          });
          return sendJson(res, 200, result, origin);
        }
        throw Error('未获取到有效的平台包，请重新发送');
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message, message: error.message }, origin);
      }
    }

    return sendJson(res, 404, { error: 'NOT_FOUND' }, origin);
  });
  return server;
}

// 通过只属于本次监听的本机控制文件交接，不信任端口返回的 PID，也不使用 Platform 令牌。
const controlFile = (port) => `bridge-${port}.json`;

async function releaseBridge(port, key) {
  if (!key) return false;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/_aipart/release`, {
      method: 'POST',
      headers: { 'X-Aipart-Release': key, Connection: 'close' },
      redirect: 'error',
      signal: AbortSignal.timeout(1500),
    });
    await response.body?.cancel();
    return response.status === 204;
  } catch {
    return false;
  }
}

const inspect = (command, args) => childProcess.execFileSync(command, args, {
  encoding: 'utf8', timeout: 3000, stdio: ['ignore', 'pipe', 'ignore'],
}).trim();

function defaultListeners() {
  let output;
  try {
    output = process.platform === 'win32'
      ? inspect('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        `Get-NetTCPConnection -LocalPort ${DEFAULT_PORT} -State Listen -ErrorAction SilentlyContinue | Select-Object -ExpandProperty OwningProcess`])
      : inspect('lsof', ['-nP', `-iTCP:${DEFAULT_PORT}`, '-sTCP:LISTEN', '-t']);
  } catch {
    // lsof 无匹配时返回 1；系统没有查询工具时仍可尝试绑定空闲端口。
    return new Set();
  }
  return new Set(output.split(/\s+/).filter((id) => /^\d+$/.test(id)).map(Number)
    .filter((pid) => pid > 1 && pid <= 2147483647 && pid !== process.pid));
}

async function clearDefaultPort(previous) {
  const initial = defaultListeners();
  if (!initial.size) return false;
  // 仅处理首次发现且仍在监听的进程；另一终端已接管时不再发信号。
  for (const signal of ['SIGTERM', 'SIGKILL']) {
    const current = defaultListeners();
    if (readJson(controlFile(DEFAULT_PORT))?.key !== previous) return false;
    let failure;
    for (const pid of initial) {
      if (!current.has(pid)) {
        initial.delete(pid);
        continue;
      }
      try {
        process.kill(pid, signal);
      } catch (error) {
        if (error.code !== 'ESRCH') failure = Error(`无法终止监听 ${DEFAULT_PORT} 的进程 ${pid}: ${error.message}`);
        initial.delete(pid);
      }
    }
    if (failure) throw failure;
    if (!initial.size) return false;
    if (signal === 'SIGTERM') await wait(300);
  }
  return true;
}

// 旧版没有交接接口。自定义端口核对监听 PID、系统用户和独立桥接命令后才可终止。
function stopLegacyBridge(port) {
  if (!process.getuid) return false;
  try {
    const listener = () => inspect('lsof', ['-nP', `-iTCP@127.0.0.1:${port}`, '-sTCP:LISTEN', '-t']);
    const pid = listener();
    if (!/^\d+$/.test(pid) || Number(pid) <= 1 || Number(pid) === process.pid) return false;
    const command = inspect('ps', ['-p', pid, '-o', 'uid=', '-o', 'command=']);
    const match = /^(\d+)\s+(?:\S*\/)?node\s+(?:\S*\/)?aipart(?:\.js)?\s+bridge(?:\s|$)/.exec(command);
    if (!match || Number(match[1]) !== process.getuid() || listener() !== pid) return false;
    return process.kill(Number(pid), 'SIGTERM');
  } catch {
    return false;
  }
}

function bind(server, port) {
  return new Promise((resolve, reject) => {
    const failed = (error) => {
      server.off('listening', ready);
      reject(error);
    };
    const ready = () => {
      server.off('error', failed);
      resolve();
    };
    server.once('error', failed);
    server.once('listening', ready);
    server.listen(port, '127.0.0.1');
  });
}

export async function listenBridge(options = {}) {
  const raw = String(options.port ?? DEFAULT_PORT);
  const requested = Number(raw);
  if (!/^\d+$/.test(raw) || requested > 65535)
    throw Error('桥接端口必须是 0 到 65535 之间的整数');
  const key = randomUUID();
  const server = createBridgeServer({ ...options, releaseKey: key });
  let stopping = false;
  if (requested) {
    const previous = readJson(controlFile(requested))?.key;
    const released = await releaseBridge(requested, previous);
    if (requested === DEFAULT_PORT) stopping = await clearDefaultPort(previous);
    else if (!released && readJson(controlFile(requested))?.key === previous)
      stopping = stopLegacyBridge(requested);
  }
  // 进程退出到端口真正释放之间有延迟。只重试绑定，不重复终止新到的监听者。
  for (let attempt = 0; ; attempt++) {
    try {
      await bind(server, requested);
      break;
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || !requested) throw error;
      if (!stopping || attempt >= 20)
        throw Object.assign(Error(`本机端口 ${requested} 已被占用，无法接管，请检查监听进程`), { code: error.code });
      await wait(50);
    }
  }
  const { port } = server.address();
  try {
    writeJson(controlFile(port), { key });
  } catch (error) {
    server.close();
    throw error;
  }
  return { server, port, url: `http://127.0.0.1:${port}` };
}
