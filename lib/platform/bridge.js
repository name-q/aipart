// 本机回环桥接服务：供 aipart Platform 网页发现、双向关联并触发本地脚手架/规则落地。
// 仅监听 127.0.0.1（默认 47821，占用时顺延到 47829），绝不绑定公网网卡。
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { homedir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { applyPulledPack, executeScaffoldSteps } from './bundle.js';

const DEFAULT_PORTS = [47821, 47822, 47823, 47824, 47825, 47826, 47827, 47828, 47829];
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

export function createBridgeServer({ workspace, onPair, onApply } = {}) {
  return http.createServer(async (req, res) => {
    const origin = req.headers.origin;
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
          const skipClone = body?.skip_clone !== undefined ? Boolean(body.skip_clone) : pack.kind === 'scaffold';
          const applied = applyPulledPack(targetWorkspace, pack, {
            targetDir: targetWorkspace,
            tag: body?.tag || body?.version_or_tag,
            answers: body?.answers ?? {},
            skipClone,
          });
          return sendJson(
            res,
            200,
            {
              ...applied,
              message:
                applied.kind === 'scaffold'
                  ? `已在本机工作区 ${applied.targetDir} 解包脚手架指引与配置（${applied.guidePath}）`
                  : `已将老员工经验包「${pack.name || applied.id}」写入本机 ${applied.guidePath} 并登记至 .aipart`,
            },
            origin,
          );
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
        return sendJson(res, 200, { ok: true, queued: true, message: '已接收来自 aipart Platform 的下发任务' }, origin);
      } catch (error) {
        return sendJson(res, 400, { ok: false, error: error.message, message: error.message }, origin);
      }
    }

    return sendJson(res, 404, { error: 'NOT_FOUND' }, origin);
  });
}

export async function listenBridge(options = {}) {
  const ports = options.port ? [Number(options.port)] : DEFAULT_PORTS;
  for (const port of ports) {
    const server = createBridgeServer(options);
    try {
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', resolve);
      });
      return { server, port, url: `http://127.0.0.1:${port}` };
    } catch (error) {
      if (error.code !== 'EADDRINUSE' || port === ports[ports.length - 1]) throw error;
    }
  }
  throw Error('无法在 127.0.0.1 绑定桥接端口');
}
