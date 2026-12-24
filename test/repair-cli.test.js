import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { openRepairs, repairSync } from '../lib/cli/repair.js';
import { saveBridgeBinding } from '../lib/platform/bridge.js';
import { currentShell, useShell } from '../lib/ui/index.js';

const runs = '/api/v1/audit/repair/runs';
const run = {
  id: 'run-123', repo_id: 'repo-1', repo_name: 'orders', branch: 'main',
  created_at: '2026-12-25T02:00:00Z', finding_count: 14, summary: 'summary',
  findings: [
    { id: 'issue', path: 'app.js', line: 3, evidence: '\x1b[31mdebug\x1b[0m' },
    { path: 'other.js', line: null, suggestion: 'suggestion' },
    ...Array.from({ length: 12 }, (_, i) => ({ path: `file-${i}.js` })),
  ],
};

async function scenario(t, actions, { gone, offline, cancelled, unfinished = [] } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'repair-cli-'));
  const prev = process.env.AIPART_HOME;
  const shell = currentShell();
  process.env.AIPART_HOME = home;
  const sync = repairSync();
  t.after(() => {
    sync.stop();
    useShell(shell);
    if (prev) process.env.AIPART_HOME = prev;
    else delete process.env.AIPART_HOME;
    fs.rmSync(home, { recursive: true, force: true });
  });
  saveBridgeBinding({ platform_url: 'https://example.test', api_token: 'device' });
  const panels = [], tasks = [], posts = [];
  let selected = [];
  let lists = 0;
  useShell({
    panel: (title, lines) => panels.push(title, ...lines),
    progress: (_, task) => task(),
    pick(_, choices, options) {
      assert.equal(options.required, false);
      assert.equal(choices.length, 14);
      assert.deepEqual(choices.filter((item) => item.checked).map((item) => item.value), selected);
      for (const item of choices) panels.push(item.name, item.description);
      selected = actions.shift();
      return selected;
    },
    choose(message, choices) {
      if (choices.some((c) => c.value === 'fix')) {
        assert.equal(choices[0].name, '修复');
        if (selected.length < run.findings.length) assert.match(message, /归档整次巡检/);
      }
      const next = actions.shift();
      assert.ok(choices.some((c) => c.value === next), `${message}: ${next}`);
      return next;
    },
    confirm(message) {
      if (tasks.length) {
        assert.match(message, /整个工作区并修复同类问题/);
        assert.equal(posts.length, 1);
      } else assert.match(message, /仓库或分支/);
      return actions.shift();
    },
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = new URL(url).pathname;
    if (options.method === 'POST') {
      posts.push({ route, body: options.body });
      if (offline) throw Error('offline');
      return Response.json({ ok: true });
    }
    if (route === '/api/v1/me') return Response.json({
      session: { kind: 'device', access_level: 'standard' }, user: { id: 'u' }, current_org: { org_id: 'o' },
    });
    if (route === runs) return Response.json({ items: ++lists > 1 && gone ? [] : [run] });
    assert.equal(route, `${runs}/${run.id}`);
    return gone ? Response.json({ code: 'AUDIT_RUN_NOT_FOUND' }, { status: 404 }) : Response.json(run);
  });
  await openRepairs({
    root: home, sync, standalone: true,
    execute(type, detail) {
      assert.deepEqual(detail.findings, selected.map((index) => run.findings[index]));
      assert.equal(detail.finding_count, selected.length);
      tasks.push(type);
      return cancelled ? null : { receipt: { unfinished } };
    },
  });
  assert.deepEqual(actions, []);
  return { panels: panels.join('\n'), tasks, posts, lists };
}

test('重新选择保留勾选，空选返回不执行任务', async (t) => {
  const { tasks, posts, panels } = await scenario(t, [run.id, ['0', '13'], 'edit', [], '']);
  assert.deepEqual(tasks, []);
  assert.deepEqual(posts, []);
  assert.match(panels, /app.js:3/);
  assert.match(panels, /other.js/);
  assert.match(panels, /suggestion/);
  assert.ok(!panels.includes('\x1b'));
});

test('详情不可见时刷新，空列表保留到退出', async (t) => {
  const { lists, panels, posts } = await scenario(t, [run.id, 'quit'], { gone: true });
  assert.equal(lists, 2);
  assert.match(panels, /暂无待修复的巡检/);
  assert.deepEqual(posts, []);
});

test('拒绝工作区不匹配时不执行修复', async (t) => {
  const { tasks, posts } = await scenario(t, [run.id, ['0'], 'fix', false]);
  assert.deepEqual(tasks, []);
  assert.deepEqual(posts, []);
});

test('修复取消时不发送完成通知', async (t) => {
  const { posts } = await scenario(t, [run.id, ['0'], 'fix', true], { cancelled: true });
  assert.deepEqual(posts, []);
});

test('仍有遗留问题时不发送完成通知', async (t) => {
  const { tasks, posts } = await scenario(t, [run.id, ['0', '13'], 'fix', true, 'quit'], { unfinished: ['app.js'] });
  assert.deepEqual(tasks, ['repair']);
  assert.deepEqual(posts, []);
});

for (const check of [false, true]) test(`批量修复后自动同步，再${check ? '执行' : '跳过'}全局检查`, async (t) => {
  const actions = [run.id, ['0', '13'], 'fix', true, check, ...(check ? ['quit'] : [])];
  const { tasks, posts, panels } = await scenario(t, actions, { offline: check });
  assert.deepEqual(tasks, check ? ['repair', 'repair-check'] : ['repair']);
  assert.deepEqual(posts, [{ route: `${runs}/${run.id}/complete`, body: undefined }]);
  assert.match(panels, check ? /已完成，待同步/ : /已完成，已同步/);
});
