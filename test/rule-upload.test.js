import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { dashboard } from '../lib/cli/dashboard.js';
import { saveBridgeBinding } from '../lib/platform/bridge.js';
import { apply } from '../lib/project/files.js';
import { init } from '../lib/project/project.js';
import { normalizeRule, saveRule } from '../lib/project/rules.js';
import { currentShell, useShell } from '../lib/ui/index.js';

const rule = normalizeRule({
  id: 'local-rule', title: '统一日志', content: '使用日志组件 token=examplevalue1234',
  decisions: '便于检索', exceptions: '跳过测试目录',
  landed: { summary: '注册拦截器', verify: '检查请求日志', files: ['private.js'] },
});

async function scenario(t, actions, { readOnly, switched, conflict, loggedOut } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'rule-upload-'));
  const shell = currentShell();
  const previous = process.env.AIPART_HOME;
  process.env.AIPART_HOME = path.join(root, '.home');
  t.after(() => {
    useShell(shell);
    if (previous === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
  });
  apply(root, init(root, 'deepseek', true));
  fs.writeFileSync(path.join(root, 'private.js'), 'PRIVATE_SOURCE');
  apply(root, [saveRule(root, rule)]);
  if (!loggedOut) saveBridgeBinding({ platform_url: 'https://example.test', api_token: 'device' });
  const posts = [], panels = [];
  const existing = new Map();
  let user = 'u';
  useShell({
    heading() {},
    panel: (title, lines) => panels.push(title, ...lines),
    progress: (_, task) => task(),
    choose(message, choices) {
      const next = actions.shift();
      assert.ok(choices.some((item) => item.value === next), `${message}: ${next}`);
      return next;
    },
    confirm(message, options) {
      assert.match(message, /所有用户可见/);
      assert.match(message, /example.test.*Alice/);
      assert.equal(options.paged, true);
      if (switched) user = 'other';
      return actions.shift();
    },
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = new URL(url).pathname;
    if (options.method === 'POST') {
      const body = JSON.parse(options.body);
      posts.push({ route, body });
      const item = { id: body.slug, kind: body.kind, mine: true, status: 'published' };
      existing.set(body.slug, item);
      return Response.json(item);
    }
    if (route === '/api/v1/me') return Response.json({
      session: { kind: 'device', access_level: readOnly ? 'read_only' : 'standard' },
      user: { id: user, display_name: 'Alice' }, current_org: { org_id: 'org' },
    });
    const id = route.split('/').at(-1);
    if (conflict) return Response.json({ id, kind: 'rule', mine: false, status: 'published' });
    return existing.has(id) ? Response.json(existing.get(id)) : Response.json({ code: 'NOT_FOUND' }, { status: 404 });
  });
  await dashboard({ root, values: {} });
  assert.deepEqual(actions, []);
  return { posts, output: panels.join('\n') };
}

const detail = ['view', rule.id, 'upload'];
test('规则详情按类别独立发布，重复上传更新原条目，不附带任务上下文', async (t) => {
  const { posts, output } = await scenario(t, [
    ...detail, 'rule', true, ...detail, 'exp', true, ...detail, 'rule', true, 'quit',
  ]);
  assert.deepEqual(posts.map(({ body }) => body.kind), ['rule', 'exp', 'rule']);
  assert.notEqual(posts[0].body.slug, posts[1].body.slug);
  assert.equal(posts[0].body.slug, posts[2].body.slug);
  for (const { route, body } of posts) {
    assert.equal(route, '/api/v1/packs/push');
    assert.match(body.slug, /^[\w-]{1,64}$/);
    assert.match(body.guide_md, /跳过测试目录[\s\S]+便于检索/);
    assert.doesNotMatch(JSON.stringify(body), /private.js|PRIVATE_SOURCE|examplevalue1234/);
    assert.deepEqual(body.trace, {});
    assert.deepEqual(body.files, []);
    assert.deepEqual(body.changes, []);
  }
  assert.doesNotMatch(posts[0].body.guide_md, /注册拦截器|检查请求日志/);
  assert.match(posts[1].body.guide_md, /注册拦截器[\s\S]+检查请求日志/);
  assert.match(output, /经验已发布/);
});

test('返回和取消发布都回到规则详情，不发送发布请求', async (t) => {
  const { posts } = await scenario(t, [...detail, '', 'upload', 'exp', false, 'back', 'quit']);
  assert.deepEqual(posts, []);
});

for (const [reason, expected] of [
  ['loggedOut', /aipart login/], ['readOnly', /没有发布权限/],
  ['switched', /已切换/], ['conflict', /未覆盖/],
]) test(`拒绝发布：${reason}`, async (t) => {
  const confirm = ['switched', 'conflict'].includes(reason) ? [true] : [];
  const { posts, output } = await scenario(t, [...detail, 'rule', ...confirm, 'quit'], { [reason]: true });
  assert.deepEqual(posts, []);
  assert.match(output, expected);
});
