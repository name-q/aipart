import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { dashboard } from '../lib/cli/dashboard.js';
import { saveBridgeBinding } from '../lib/platform/bridge.js';
import { originalForLegacyImport } from '../lib/platform/bundle.js';
import { linksFor, pushVersion } from '../lib/platform/rule-versions.js';
import { apply } from '../lib/project/files.js';
import { init } from '../lib/project/project.js';
import { normalizeRule, rules, saveRule } from '../lib/project/rules.js';
import { createTraceRecorder, tracesDir } from '../lib/task/trace.js';
import { currentShell, useShell } from '../lib/ui/index.js';

const rule = normalizeRule({
  id: 'local-rule', title: '统一日志', content: '使用日志组件 token=examplevalue1234',
  decisions: '便于检索', exceptions: '跳过测试目录',
  landed: { summary: '注册拦截器', verify: '检查请求日志', files: ['private.js'] },
});

async function scenario(t, actions, { readOnly, switched, conflict, loggedOut, imported, ruleIds, latestOnly, noDiff } = {}) {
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
  if (imported) apply(root, [saveRule(root, imported)]);
  if (ruleIds) {
    const recorder = createTraceRecorder(root, { description: '记录任务 token=examplevalue1234' });
    if (!noDiff) recorder.recordEvent({ type: 'write', path: 'private.js', diff: '--- a/private.js\n+++ b/private.js\n-old\n+demo()' });
    recorder.save({ ruleIds });
    if (latestOnly) fs.unlinkSync(path.join(tracesDir(root), `${rule.id}.json`));
  }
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
      const last = existing.get(body.slug);
      const { expected_version, ...content } = body;
      assert.equal(expected_version, last?.version ?? '');
      const version = !last ? '1.0.0' : JSON.stringify(content) === last.content ? last.version : `1.0.${Number(last.version.slice(4)) + 1}`;
      const item = { id: body.slug, kind: body.kind, mine: true, status: 'published', version, content: JSON.stringify(content) };
      existing.set(body.slug, item);
      return Response.json(item);
    }
    if (route === '/api/v1/me') return Response.json({
      session: { kind: 'device', access_level: readOnly ? 'read_only' : 'standard' },
      user: { id: user, display_name: 'Alice' }, current_org: { org_id: 'org' },
    });
    assert.equal(route, '/api/v1/pack-versions');
    const ids = new URL(url).searchParams.get('ids').split(',');
    const items = ids.map((id) => conflict ? { id, kind: 'rule', mine: false, version: '1.0.0' } : existing.get(id)).filter(Boolean);
    return Response.json({ versioning: 1, items });
  });
  await dashboard({ root, values: {} });
  assert.deepEqual(actions, []);
  return { posts, output: panels.join('\n'), root };
}

test('只清理旧版导入的重复记录，取消不删除，保留原规则和落地文件', async (t) => {
  const id = 'exp-' + 'b'.repeat(32);
  const guide = `.aipart-packs/${id}/GUIDE.md`;
  const imported = normalizeRule({
    id, title: rule.title,
    content: `${rule.content}\n请结合 ${guide} 中的实战对话决策、真实 Diff 与案例代码按当前项目结构灵活落地（尊重项目唯一性，不做生硬路径套用）。`,
    landed: { files: [guide], summary: `已从 aipart Platform 注入老员工经验包（1.0.0），指引位于 ${guide}` },
  });
  assert.equal(originalForLegacyImport(imported, [rule]), rule);
  assert.equal(originalForLegacyImport(imported, [{ ...rule, content: '同名但正文不同' }]), undefined);
  assert.equal(originalForLegacyImport({ ...imported, landed: rule.landed }, [rule]), undefined);
  const { root, output, posts } = await scenario(t, [
    'view', id, 'deduplicate', 'no', 'deduplicate', 'yes', 'quit',
  ], { imported });
  assert.match(output, /保留第 1 条规则.*第 2 条记录/);
  assert.deepEqual(rules(root).map((item) => item.id), [rule.id]);
  assert.equal(fs.readFileSync(path.join(root, 'private.js'), 'utf8'), 'PRIVATE_SOURCE');
  assert.deepEqual(posts, []);
});

const detail = ['view', rule.id, 'upload'];
test('远端已有新版或确认后并发更新，不覆盖远端', async () => {
  const bundle = { slug: 'test', kind: 'rule' };
  const item = { id: 'test', kind: 'rule', version: '1.0.2', mine: true };
  const posts = [];
  const request = async (_, method, body) => {
    if (method !== 'POST') return { data: { versioning: 1, items: [item] } };
    posts.push(body);
    throw Object.assign(Error('conflict'), { status: 409 });
  };
  await assert.rejects(pushVersion(request, bundle, { version: '1.0.1' }), /版本已变化/);
  assert.deepEqual(posts, []);
  await assert.rejects(pushVersion(request, bundle, item), { status: 409 });
  assert.deepEqual(posts, [{ ...bundle, expected_version: '1.0.2' }]);
});

test('录制案例更新同一条规则，案例仅提取录制的新增行', async (t) => {
  const { posts, output } = await scenario(t, [
    ...detail, 'rule', true, ...detail, 'recorded', true, 'quit',
  ], { ruleIds: [rule.id] });
  const { body } = posts[1];
  assert.equal(posts[0].body.expected_version, '');
  assert.equal(body.expected_version, '1.0.0');
  assert.match(output, /v1\.0\.1/);
  assert.equal(body.slug, posts[0].body.slug);
  assert.equal(body.kind, 'rule');
  assert.equal(body.trace.rule_id, rule.id);
  assert.equal(body.trace.conversation.length, 2);
  assert.match(body.changes[0].diff, /-old\n\+demo/);
  assert.deepEqual(body.files, [{ path: 'private.js', kind: 'snippet', content: 'demo()' }]);
  assert.match(output, /过程记录 2 条 · 代码 Diff 1 份 · 案例代码 1 个/);
  assert.match(output, /记录任务[\s\S]*代码 Diff · private.js[\s\S]*-old\n\+demo\(\)\n案例代码 · private.js\ndemo\(\)/);
  assert.doesNotMatch(output.slice(output.lastIndexOf('发布预览')) + JSON.stringify(body), /PRIVATE_SOURCE|examplevalue1234/);
});

test('经验独立计版，录制案例包含总结和验证，重复发布不涨版本', async (t) => {
  const { posts, root } = await scenario(t, [
    ...detail, 'rule', true, ...detail, 'exp', true, ...detail, 'recordedExp', true, ...detail, 'recordedExp', true, 'quit',
  ], { ruleIds: [rule.id] });
  const { body } = posts.at(-1);
  assert.equal(body.kind, 'exp');
  assert.equal(body.expected_version, '1.0.1');
  assert.match(body.guide_md, /注册拦截器[\s\S]+检查请求日志/);
  assert.equal(body.files[0].content, 'demo()');
  assert.match(body.changes[0].diff, /-old/);
  assert.equal(body.trace.conversation.length, 2);
  assert.deepEqual(linksFor(root, 'https://example.test', rule.id).map(({ kind, version }) => [kind, version]),
    [['rule', '1.0.0'], ['exp', '1.0.1']]);
});

test('取消录制案例预览不发布', async (t) => {
  const { posts } = await scenario(t, [...detail, 'recorded', false, 'back', 'quit'], { ruleIds: [rule.id] });
  assert.deepEqual(posts, []);
});

for (const [reason, options] of [
  ['无录制', {}], ['其他规则', { ruleIds: ['other'] }], ['多规则', { ruleIds: [rule.id, 'other'] }],
  ['只有 latest.json', { ruleIds: [rule.id], latestOnly: true }], ['无 Diff', { ruleIds: [rule.id], noDiff: true }],
]) {
  test(`不发布录制案例：${reason}`, async (t) => {
    const { posts, output } = await scenario(t, [...detail, 'recorded', 'quit'], options);
    assert.deepEqual(posts, []);
    assert.match(output, /独立录制/);
  });
}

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
    assert.deepEqual(body.trace, { rule_id: rule.id });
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
