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
import { computePayloadDigest } from '../lib/solution/draft.js';
import { createTraceRecorder } from '../lib/task/trace.js';
import { currentShell, useShell } from '../lib/ui/index.js';

const rule = normalizeRule({
  id: 'local-rule',
  title: '统一日志',
  content: '使用日志组件 token=examplevalue1234',
  decisions: '便于检索',
  exceptions: '跳过测试目录',
  landed: { summary: '注册拦截器', verify: '检查请求日志', files: ['private.js'] },
});

async function scenario(t, actions, { readOnly, switched, conflict, loggedOut, imported, withTrace } = {}) {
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
  if (withTrace) {
    const recorder = createTraceRecorder(root, { description: '敏感原始对话 RAW_CONVERSATION_TEXT' });
    recorder.recordEvent({
      type: 'write',
      path: 'private.js',
      diff: '--- a/private.js\n+++ b/private.js\n-RAW_DIFF_OLD\n+RAW_DIFF_NEW',
    });
    recorder.save({ ruleIds: [rule.id] });
  }
  if (!loggedOut) saveBridgeBinding({ platform_url: 'https://example.test', api_token: 'device' });
  const posts = [];
  const panels = [];
  const published = new Map();
  let user = 'u';
  useShell({
    heading() {},
    panel: (title, lines) => panels.push(title, ...lines),
    progress: (_, task) => task(),
    choose(message, choices) {
      // 确保已移除任何“含录制案例”的原始素材上传隐藏选项（A02）
      assert.ok(!choices.some((c) => c.value === 'recorded' || c.value === 'recordedExp'));
      const next = actions.shift();
      assert.ok(choices.some((item) => item.value === next), `${message}: ${next}`);
      return next;
    },
    confirm(message, options) {
      assert.match(message, /example.test.*Alice/);
      assert.equal(options.paged, true);
      if (switched) user = 'other';
      return actions.shift();
    },
  });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const route = new URL(url).pathname;
    if (options?.method === 'POST') {
      const body = JSON.parse(options.body);
      posts.push({ route, body });
      if (conflict) {
        return new Response(JSON.stringify({ code: 'VERSION_CONFLICT', msg: '目标版本已存在不同内容，未覆盖' }), {
          status: 409,
          headers: { 'content-type': 'application/json' },
        });
      }
      const key = `${body.solution_id}@${body.version}`;
      const normPayload = {
        ...body.payload,
        solution_id: body.solution_id,
        slug: body.slug,
        version: body.version,
      };
      const digest = computePayloadDigest(normPayload);
      const record = {
        solution_id: body.solution_id,
        namespace: 'alice',
        slug: body.slug,
        address: `@alice/${body.slug}`,
        version: body.version,
        visibility: body.visibility,
        payload_digest: digest,
      };
      published.set(key, record);
      return Response.json(record);
    }
    if (route === '/api/v1/me') {
      return Response.json({
        session: { kind: 'device', access_level: readOnly ? 'read_only' : 'standard' },
        user: { id: user, display_name: 'Alice' },
        current_org: { org_id: 'org' },
      });
    }
    assert.equal(route, '/api/v1/pack-versions');
    return Response.json({ versioning: 1, items: [] });
  });
  await dashboard({ root, values: {} });
  assert.deepEqual(actions, []);
  return { posts, output: panels.join('\n'), root };
}

test('只清理旧版导入的重复记录，取消不删除，保留原规则和落地文件', async (t) => {
  const id = 'exp-' + 'b'.repeat(32);
  const guide = `.aipart-packs/${id}/GUIDE.md`;
  const imported = normalizeRule({
    id,
    title: rule.title,
    content: `${rule.content}\n请结合 ${guide} 中的实战对话决策、真实 Diff 与案例代码按当前项目结构灵活落地（尊重项目唯一性，不做生硬路径套用）。`,
    landed: { files: [guide], summary: `已从 aipart Platform 注入老员工经验包（1.0.0），指引位于 ${guide}` },
  });
  assert.equal(originalForLegacyImport(imported, [rule]), rule);
  assert.equal(originalForLegacyImport(imported, [{ ...rule, content: '同名但正文不同' }]), undefined);
  assert.equal(originalForLegacyImport({ ...imported, landed: rule.landed }, [rule]), undefined);
  const { root, output, posts } = await scenario(
    t,
    ['view', id, 'deduplicate', 'no', 'deduplicate', 'yes', 'quit'],
    { imported },
  );
  assert.match(output, /保留第 1 条规则.*第 2 条记录/);
  assert.deepEqual(
    rules(root).map((item) => item.id),
    [rule.id],
  );
  assert.equal(fs.readFileSync(path.join(root, 'private.js'), 'utf8'), 'PRIVATE_SOURCE');
  assert.deepEqual(posts, []);
});

const detail = ['view', rule.id, 'upload'];

test('远端已有新版或确认后并发更新，不覆盖远端', async () => {
  const bundle = { slug: 'test', kind: 'rule' };
  const item = { id: 'test', kind: 'rule', version: '1.2.0', mine: true };
  const posts = [];
  const request = async (_, method, body) => {
    if (method !== 'POST') return { data: { versioning: 1, items: [item] } };
    posts.push(body);
    throw Object.assign(Error('conflict'), { status: 409 });
  };
  await assert.rejects(pushVersion(request, bundle, { version: '1.1.0' }), /版本已变化/);
  assert.deepEqual(posts, []);
  await assert.rejects(pushVersion(request, bundle, item), { status: 409 });
  assert.deepEqual(posts, [{ ...bundle, expected_version: '1.2.0' }]);
});

test('规则详情支持仅生成本地明文草稿，不自动上传', async (t) => {
  const { posts, output } = await scenario(t, [...detail, 'draft', 'quit'], { withTrace: true });
  assert.deepEqual(posts, []);
  assert.match(output, /本地解决方案草稿已保存/);
});

test('即使存在本地录制记录，发布统一方案也绝不携带原始对话与原始 Git Diff（A02）', async (t) => {
  const { posts, output, root } = await scenario(
    t,
    [...detail, 'private', true, ...detail, 'public', true, 'quit'],
    { withTrace: true },
  );
  assert.equal(posts.length, 2);
  assert.equal(posts[0].route, '/api/v1/solutions/publish');
  assert.equal(posts[0].body.visibility, 'private');
  assert.equal(posts[1].body.visibility, 'public');
  for (const { body } of posts) {
    const serialized = JSON.stringify(body);
    assert.doesNotMatch(
      serialized,
      /RAW_CONVERSATION_TEXT|RAW_DIFF_OLD|RAW_DIFF_NEW|private\.js|PRIVATE_SOURCE|examplevalue1234/,
    );
    assert.equal(body.payload.schema, 'aipart-solution/v1');
    assert.equal(body.payload.constraints[0].constraint_id, rule.id);
    assert.ok(!('conversation' in body));
    assert.ok(!('changes' in body));
    assert.ok(!('trace' in body));
  }
  assert.match(output, /已发布/);
  const links = linksFor(root, 'https://example.test', rule.id);
  assert.equal(links.length, 1);
  assert.equal(links[0].version, '1.0.0');
});

test('返回和取消发布都回到规则详情，不发送发布请求', async (t) => {
  const { posts } = await scenario(t, [...detail, '', 'upload', 'private', false, 'back', 'quit']);
  assert.deepEqual(posts, []);
});

for (const [reason, expected] of [
  ['loggedOut', /aipart login/],
  ['readOnly', /没有发布权限/],
  ['switched', /已切换/],
  ['conflict', /未覆盖/],
]) {
  test(`拒绝发布：${reason}`, async (t) => {
    const confirm = ['switched', 'conflict'].includes(reason) ? [true] : [];
    const { posts, output } = await scenario(t, [...detail, 'private', ...confirm, 'quit'], {
      [reason]: true,
    });
    if (reason !== 'conflict') assert.deepEqual(posts, []);
    assert.match(output, expected);
  });
}
