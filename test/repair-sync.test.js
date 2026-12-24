import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { saveBridgeBinding } from '../lib/platform/bridge.js';
import { platformHome, readJson } from '../lib/platform/files.js';
import { createRepairSync, listRepairs, repairDetail } from '../lib/platform/repair.js';

const instance = 'http://127.0.0.1:8080';
const runs = '/api/v1/audit/repair/runs';
const owner = { instance, user: 'u', org: 'o' };
const login = (platform_url = instance, api_token = 'device') => saveBridgeBinding({ platform_url, api_token });
const queue = () => fs.readdirSync(platformHome()).filter((name) => name.startsWith('repair-')).map(readJson);

function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-sync-'));
  const prev = process.env.AIPART_HOME;
  process.env.AIPART_HOME = home;
  t.after(() => {
    if (prev) process.env.AIPART_HOME = prev;
    else delete process.env.AIPART_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });
  login();
  const server = {
    me: { session: { kind: 'device', access_level: 'standard' }, user: { id: 'u' }, current_org: { org_id: 'o' } },
    calls: [], errors: [],
    respond: () => Response.json({ ok: true }),
    start() {
      const sync = createRepairSync((e) => server.errors.push(e));
      t.after(sync.stop);
      return sync;
    },
  };
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = new URL(url).pathname;
    server.calls.push({ route, ...options });
    return route === '/api/v1/me' ? Response.json(server.me) : server.respond(route);
  });
  return server;
}

test('完成先落盘，响应丢失后隐藏旧 ID，重启按实例、账号和组织补发', async (t) => {
  const server = setup(t);
  let saved;
  server.respond = () => {
    saved = queue();
    throw Error('lost');
  };
  const sync = server.start();
  assert.equal(await sync.complete({ ...owner, other: 'secret' }, 'old'), false);
  sync.stop();
  assert.deepEqual(saved, [{ ...owner, id: 'old' }]);
  server.respond = () => Response.json({ items: [{ id: 'old' }, { id: 'new' }] });
  assert.deepEqual((await listRepairs()).items, [{ id: 'new' }]);
  server.calls.length = 0;
  const restart = server.start();
  login('http://127.0.0.1:8081');
  await restart.start();
  login();
  server.me.user.id = 'another';
  await restart.start();
  server.me.user.id = 'u';
  server.me.current_org.org_id = 'other';
  await restart.start();
  assert.deepEqual(queue(), saved);
  server.me.current_org.org_id = 'o';
  server.respond = () => Response.json({ ok: true });
  await restart.start();
  assert.deepEqual(queue(), []);
  assert.deepEqual(server.calls.map((c) => c.route), [...Array(4).fill('/api/v1/me'), runs + '/old/complete']);
  for (const c of server.calls) {
    assert.equal(c.headers.Authorization, 'Bearer device');
    assert.equal(c.body, undefined);
  }
  assert.equal(server.calls.at(-1).method, 'POST');
});

test('仅详情的指定 404 表示刷新；完成只接受 200 ok，限流和服务错误保留并去重', async (t) => {
  const server = setup(t);
  const sync = server.start();
  server.respond = () => Response.json({ code: 'AUDIT_RUN_NOT_FOUND' }, { status: 404 });
  assert.equal(await repairDetail(owner, 'old'), null);
  assert.equal(await sync.complete(owner, 'old'), false);
  assert.equal(server.errors[0].status, 404);
  for (const status of [429, 503, 201, 200]) {
    server.respond = () => Response.json({ ok: status !== 200 }, { status });
    assert.equal(await sync.complete(owner, 'old'), false);
    assert.equal(queue().length, 1);
  }
  assert.equal(server.errors.length, 3);
});

for (const status of [401, 403]) test(`${status} 暂停补发，重新登录后核对身份并补发`, async (t) => {
  const server = setup(t);
  const sync = server.start();
  server.respond = () => Response.json({ code: 'DENIED' }, { status });
  assert.equal(await sync.complete(owner, 'old'), false);
  await sync.start();
  assert.equal(server.calls.length, 2);
  assert.equal(server.errors[0].status, status);
  login(instance, 'new-token');
  server.respond = () => Response.json({ ok: true });
  await sync.start();
  assert.equal(server.calls.at(-1).headers.Authorization, 'Bearer new-token');
  assert.deepEqual(queue(), []);
});

test('拒绝网页会话、详情串号和只读授权写入', async (t) => {
  const server = setup(t);
  server.me.session.kind = 'web';
  await assert.rejects(listRepairs(), { kind: 'protocol' });
  server.me.session = { kind: 'device', access_level: 'read_only' };
  await assert.rejects(repairDetail({ ...owner, org: 'other' }, 'old'), { code: 'targetChanged' });
  server.respond = () => Response.json({ id: 'new', findings: [{}] });
  await assert.rejects(repairDetail(owner, 'old'), { kind: 'protocol' });
  assert.equal(await server.start().complete(owner, 'old'), false);
  assert.equal(server.calls.some((c) => c.method === 'POST'), false);
  assert.equal(server.errors[0].status, 403);
});
