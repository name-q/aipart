import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { PlatformError } from './client.js';
import { platformHome, readJson, removeJson, writeJson } from './files.js';
import { SettingsError } from './settings.js';
import { currentLogin, identify, invalid, sameLogin, sameOwner, validId } from './terminal.js';

const runs = '/api/v1/audit/repair/runs';
const runPath = (id) => {
  if (!validId(id)) throw invalid();
  return `${runs}/${encodeURIComponent(id)}`;
};

// 一个通知一个原子文件，桥接和控制台并行运行时不会覆盖其他巡检的通知。
function filename({ instance, user, org, id }) {
  const key = JSON.stringify([instance, user, org, id]);
  return 'repair-' + createHash('sha256').update(key).digest('hex') + '.json';
}

function pending(owner) {
  const dir = platformHome();
  if (!fs.existsSync(dir)) return [];
  const items = [];
  for (const name of fs.readdirSync(dir)) {
    if (!/^repair-[a-f0-9]{64}\.json$/.test(name)) continue;
    const item = readJson(name);
    if (item && sameOwner(item, owner) && validId(item.id) && name === filename(item)) items.push(item);
  }
  return items;
}

export async function listRepairs() {
  return identify(currentLogin(), async ({ owner, request }) => {
    // 列表请求期间后台可能刚好补发成功，仍需过滤旧响应里的这批巡检。
    const hidden = new Set(pending(owner).map((item) => item.id));
    const { data } = await request(runs);
    if (!Array.isArray(data?.items) || data.items.some((run) => !validId(run?.id))) throw invalid();
    for (const item of pending(owner)) hidden.add(item.id);
    return { owner, items: data.items.filter((run) => !hidden.has(run.id)) };
  });
}

export async function repairDetail(owner, id) {
  return identify(currentLogin(), async (connection) => {
    if (!sameOwner(owner, connection.owner)) throw new SettingsError('targetChanged');
    if (readJson(filename({ ...owner, id }))) return null;
    try {
      const { data } = await connection.request(runPath(id));
      if (data?.id !== id || !Array.isArray(data.findings) || !data.findings.length) throw invalid();
      return data;
    } catch (error) {
      if (error.status === 404 && error.code === 'AUDIT_RUN_NOT_FOUND') return null;
      throw error;
    }
  });
}

async function deliver({ owner, request, readOnly }) {
  let unexpected;
  for (const item of pending(owner)) {
    if (readOnly) throw new PlatformError({ kind: 'business', status: 403, message: 'read_only' });
    try {
      const { status, data } = await request(runPath(item.id) + '/complete', 'POST');
      if (status !== 200 || data?.ok !== true) throw invalid();
      removeJson(filename(item));
    } catch (error) {
      if (!(error instanceof PlatformError) || transient(error) || [401, 403].includes(error.status)) throw error;
      unexpected ??= error;
    }
  }
  if (unexpected) throw unexpected;
}

const transient = (error) => error.kind === 'offline' || error.status === 429 || error.status >= 500;

export function createRepairSync(onError = () => {}) {
  const controller = new AbortController();
  let timer;
  let running;
  let paused;
  let failures = 0;
  const sync = async () => {
    clearTimeout(timer);
    let delay = 30000;
    let login;
    try {
      login = currentLogin();
      if (paused && sameLogin(paused, login)) return;
      paused = null;
      if (login) await identify(login, deliver, controller.signal);
      failures = 0;
    } catch (error) {
      if (controller.signal.aborted) return;
      if (transient(error)) {
        delay = Math.min(300000, 2000 * 2 ** failures++);
      } else {
        if ([401, 403].includes(error.status) || error instanceof SettingsError) paused = login;
        else delay = 300000;
        onError(error);
      }
    } finally {
      if (!controller.signal.aborted) timer = setTimeout(start, delay).unref();
    }
  };
  const start = () => running ??= sync().finally(() => { running = null; });
  return {
    start,
    async complete({ instance, user, org }, id) {
      if (![instance, user, org, id].every(validId)) throw invalid();
      const item = { instance, user, org, id };
      const name = filename(item);
      writeJson(name, item);
      if (running) await running;
      if (readJson(name)) await start();
      return !readJson(name);
    },
    stop() {
      clearTimeout(timer);
      controller.abort();
    },
  };
}
