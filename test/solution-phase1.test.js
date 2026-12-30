import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { apply } from '../lib/project/files.js';
import { init } from '../lib/project/project.js';
import { normalizeRule, saveRule } from '../lib/project/rules.js';
import { distillSolutionDraft } from '../lib/solution/distill.js';
import {
  canonicalJsonString,
  computePayloadDigest,
  readDraft,
  runDraftChecks,
  scanDraftSecrets,
  suggestNextVersion,
  validSemver,
  writeDraft,
} from '../lib/solution/draft.js';
import {
  buildPublishRequest,
  fetchFrozenSolutionPayload,
  parseSolutionAddress,
  publishSolutionDraft,
} from '../lib/solution/publish.js';
import { createTraceRecorder } from '../lib/task/trace.js';

function withTempWorkspace(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'solution-p1-'));
  const prevHome = process.env.AIPART_HOME;
  process.env.AIPART_HOME = path.join(root, '.aipart-home');
  t.after(() => {
    if (prevHome === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = prevHome;
    fs.rmSync(root, { recursive: true, force: true });
  });
  apply(root, init(root, 'deepseek', true));
  return root;
}

test('A01: 本地任务蒸馏生成明文草稿，不自动上传，重复蒸馏沿用稳定 ID', async (t) => {
  const root = withTempWorkspace(t);
  const rule = normalizeRule({
    id: 'c-token-lock',
    title: '并发 401 单飞刷新',
    content: '并发请求收到 401 时必须挂起队列，仅发起一次刷新',
    decisions: '防止重复刷新触发服务端踢出登录',
  });
  apply(root, [saveRule(root, rule)]);

  const recorder = createTraceRecorder(root, { description: '修复并发刷新问题' });
  recorder.recordEvent({
    type: 'write',
    path: 'src/auth.ts',
    diff: '--- a/src/auth.ts\n+++ b/src/auth.ts\n-refresh()\n+enqueueRefresh()',
  });
  recorder.save({ ruleIds: [rule.id] });

  let networkCalls = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    networkCalls++;
    throw Error('distill 绝不应发起网络上传');
  });

  const first = await distillSolutionDraft(root, {
    selector: rule.id,
    llmTurn: async ({ material }) => {
      assert.equal(material.rules[0].id, 'c-token-lock');
      return JSON.stringify({
        slug: 'token-refresh-queue',
        presentation: {
          title: '双 Token 并发无感刷新队列',
          background_md: '并发接口同时 401 时的单飞队列处理方案。',
          scenarios_md: '适用于前后端分离鉴权客户端。',
        },
        summary: '通过单飞锁与订阅队列解决并发 Token 刷新竞态。',
        environment: { stacks: ['typescript'] },
        constraints: [
          {
            constraint_id: 'c-token-lock',
            title: '并发 401 单飞刷新',
            why: '重复调用刷新接口会导致旧刷新令牌失效触发踢人。',
            what: '维护模块级刷新状态锁并将并发 401 请求推入等待队列。',
            scope: '.',
            trigger: '鉴权拦截器',
            requires_scaffold: false,
          },
        ],
        scaffolds: [
          {
            path: 'auth/refreshQueue.ts',
            content: 'export function createRefreshQueue() {}\n',
            description: '刷新队列骨架',
          },
        ],
        checks: [{ id: 'chk-type', name: '类型检查', command: 'node -e "process.exit(0)"' }],
      });
    },
  });

  assert.equal(networkCalls, 0);
  assert.ok(fs.existsSync(path.join(first.draftDir, 'presentation.json')));
  assert.ok(fs.existsSync(path.join(first.draftDir, 'payload', 'manifest.json')));
  assert.ok(fs.existsSync(path.join(first.draftDir, 'payload', 'constraints', 'c-token-lock.md')));
  assert.ok(fs.existsSync(path.join(first.draftDir, 'payload', 'scaffolds', 'auth', 'refreshQueue.ts')));

  // 重复蒸馏同一草稿：原约束保留稳定 ID，新增约束分配新 ID
  const second = await distillSolutionDraft(root, {
    selector: rule.id,
    draftDir: first.draftDir,
    llmTurn: async () =>
      JSON.stringify({
        slug: 'token-refresh-queue',
        presentation: { title: '双 Token 并发无感刷新队列' },
        summary: '更新摘要',
        constraints: [
          {
            title: '并发 401 单飞刷新',
            why: '重复调用刷新接口会导致旧刷新令牌失效。',
            what: '维护单飞锁。',
          },
          {
            title: '刷新失败必须清空队列',
            why: '防止挂起请求永久悬空导致内存泄漏。',
            what: '在 catch 分支遍历 reject 并置空队列。',
          },
        ],
      }),
  });

  assert.equal(second.draft.payload.solution_id, first.draft.payload.solution_id);
  assert.equal(second.draft.payload.constraints[0].constraint_id, 'c-token-lock');
  assert.notEqual(second.draft.payload.constraints[1].constraint_id, 'c-token-lock');
});

test('A02 & A03: 用户可自由增删草稿约束与骨架，已删约束 ID 不可复用，疑似 Token 仅提醒不阻断，上传不含原始素材', async (t) => {
  const root = withTempWorkspace(t);
  const draftDir = path.join(root, 'my-draft');

  writeDraft(draftDir, {
    solution_id: 'sol-edit-test',
    slug: 'editable-solution',
    version: '1.0.0',
    presentation: { title: '可编辑方案', background_md: '背景说明' },
    summary: '测试自由编辑',
    constraints: [
      {
        constraint_id: 'c-first',
        title: '第一条约束',
        why: '原因一',
        what: '要求一',
      },
      {
        constraint_id: 'c-to-remove',
        title: '将被删除的约束',
        why: '原因二',
        what: '要求二',
      },
    ],
    scaffolds: [{ path: 'template.js', content: 'export const x = 1;\n' }],
  });

  // 用户在文件系统中直接删除一条约束、新增一条带疑似 Token 的手写约束、删除骨架文件
  fs.rmSync(path.join(draftDir, 'payload', 'constraints', 'c-to-remove.md'));
  fs.rmSync(path.join(draftDir, 'payload', 'scaffolds', 'template.js'));
  fs.writeFileSync(
    path.join(draftDir, 'payload', 'constraints', 'custom-added.md'),
    [
      '# 新增约束',
      '',
      '## Why',
      '示例原因',
      '',
      '## What',
      '示例配置示意 sk-abcdefghijklmnopqrstuvwxyz123456',
    ].join('\n'),
    'utf8',
  );

  const warnings = scanDraftSecrets(draftDir);
  assert.equal(warnings.length, 1);
  assert.match(warnings[0].file, /payload\/constraints\/custom-added\.md/);
  assert.equal(warnings[0].line, 7);

  // 非阻断构建发布体，且严格只含草稿字段，不含任何原始录制或工作区源码
  const built = buildPublishRequest(draftDir);
  assert.equal(built.requestBody.visibility, 'private');
  assert.equal(built.requestBody.payload.constraints.length, 2);
  assert.equal(built.requestBody.payload.scaffolds.length, 0);
  assert.deepEqual(Object.keys(built.requestBody).sort(), [
    'payload',
    'presentation',
    'slug',
    'solution_id',
    'version',
    'visibility',
  ]);

  // 尝试把已删除的 c-to-remove 复用给新约束时必须报错拦截（PRD 7.2）
  fs.writeFileSync(
    path.join(draftDir, 'payload', 'constraints', 'reuse.md'),
    ['---', 'constraint_id: c-to-remove', 'title: "非法复用"', '---', '## Why', 'a', '## What', 'b'].join('\n'),
    'utf8',
  );
  assert.throws(() => readDraft(draftDir), /已移除/);
});

test('A04, A06 & A07: 展示层与冻结载荷物理隔离、检查记录防串版、多版本不可变与自动建议递增版本', async (t) => {
  const root = withTempWorkspace(t);
  const draftDir = path.join(root, 'versioned-draft');

  writeDraft(draftDir, {
    solution_id: 'sol-iso-1',
    slug: 'isolated-pack',
    version: '1.0.0',
    presentation: {
      title: '初始网页标题',
      background_md: '初始网页背景介绍',
      scenarios_md: '初始适用场景',
    },
    summary: '载荷内摘要',
    constraints: [
      {
        constraint_id: 'c-1',
        title: '核心约束',
        why: '踩坑原因',
        what: '执行要求 v1',
        check_ids: ['chk-ok'],
      },
    ],
    checks: [{ id: 'chk-ok', name: '语法自检', command: 'node -e "process.exit(0)"' }],
  });

  // 显式运行草稿检查生成绑定当前载荷摘要的验证记录
  const record = runDraftChecks(draftDir, { cwd: root });
  assert.equal(record.checks[0].status, 'passed');

  // 模拟 Platform 服务端存储：分别保管 presentation 与不可变 versions Map
  const serverSolutions = new Map();
  const serverVersions = new Map();
  const requestFn = async (apiPath, method, body) => {
    if (method === 'POST' && apiPath === '/api/v1/solutions/publish') {
      const key = `${body.solution_id}@${body.version}`;
      const normPayload = {
        ...body.payload,
        solution_id: body.solution_id,
        slug: body.slug,
        version: body.version,
      };
      const digest = computePayloadDigest(normPayload);
      if (body.author_validation && body.author_validation.payload_digest !== digest) {
        throw Object.assign(Error('VALIDATION_STALE'), { status: 409 });
      }
      const prevVer = serverVersions.get(key);
      if (prevVer) {
        if (prevVer.payload_digest === digest) return { data: { ...prevVer.meta, idempotent: true } };
        throw Object.assign(Error('VERSION_CONFLICT'), { status: 409 });
      }
      const meta = {
        solution_id: body.solution_id,
        namespace: 'alice',
        slug: body.slug,
        address: `@alice/${body.slug}`,
        version: body.version,
        visibility: body.visibility,
        payload_digest: digest,
      };
      serverSolutions.set(body.solution_id, {
        ...meta,
        presentation: { ...body.presentation },
      });
      serverVersions.set(key, {
        meta,
        payload_digest: digest,
        payload: normPayload,
      });
      return { data: meta };
    }
    if (method === 'GET' && apiPath.startsWith('/api/v1/solutions/by-ref/alice/isolated-pack/payload')) {
      const ver = new URL('https://x.test' + apiPath).searchParams.get('version') || '1.0.0';
      const hit = serverVersions.get(`sol-iso-1@${ver}`);
      // 模拟物理隔离：绝不返回 presentation
      return {
        data: {
          solution_id: 'sol-iso-1',
          namespace: 'alice',
          slug: 'isolated-pack',
          address: '@alice/isolated-pack',
          version: ver,
          payload_digest: hit.payload_digest,
          deprecated: false,
          deprecation_reason: '',
          replacement_solution_id: null,
          payload: hit.payload,
        },
      };
    }
    throw Error(`Unexpected route: ${method} ${apiPath}`);
  };

  // 发布 1.0.0（含有效验证记录）
  const pub1 = await publishSolutionDraft(draftDir, { requestFn, instance: 'https://example.test' });
  assert.equal(pub1.result.version, '1.0.0');
  assert.equal(pub1.skippedStaleValidation, false);

  // 下载 1.0.0 冻结载荷
  const dlBeforeWebEdit = await fetchFrozenSolutionPayload('@alice/isolated-pack@1.0.0', { requestFn });

  // A04: 模拟网页原地修改标题、背景、适用场景后，同版本 CLI 下载的载荷与摘要逐字节不变
  serverSolutions.get('sol-iso-1').presentation = {
    title: '网页修改后的新标题',
    background_md: '大幅改写后的网页背景长文',
    scenarios_md: '全新适用场景文档',
  };
  const dlAfterWebEdit = await fetchFrozenSolutionPayload('@alice/isolated-pack@1.0.0', { requestFn });
  assert.deepEqual(dlAfterWebEdit, dlBeforeWebEdit);
  assert.equal(canonicalJsonString(dlAfterWebEdit.payload), canonicalJsonString(dlBeforeWebEdit.payload));

  // A07: 修改本地约束载荷但不重跑检查，旧验证记录必须自动标记失效并跳过上传，允许无验证记录发新版 1.0.1
  const cFile = path.join(draftDir, 'payload', 'constraints', 'c-1.md');
  fs.writeFileSync(
    cFile,
    fs.readFileSync(cFile, 'utf8').replace('执行要求 v1', '执行要求 v2（收紧边界）'),
    'utf8',
  );
  const inspected = readDraft(draftDir);
  assert.equal(inspected.validationStale, true);
  assert.equal(inspected.authorValidation, null);

  const built2 = buildPublishRequest(draftDir);
  assert.equal(built2.requestBody.version, '1.0.1');
  assert.equal('author_validation' in built2.requestBody, false);
  assert.equal(built2.skippedStaleValidation, true);

  // A06: 发布新版 1.0.1，旧版 1.0.0 仍可按原版本获取相同冻结载荷
  const pub2 = await publishSolutionDraft(draftDir, { requestFn, instance: 'https://example.test' });
  assert.equal(pub2.result.version, '1.0.1');
  const dlOld = await fetchFrozenSolutionPayload('@alice/isolated-pack@1.0.0', { requestFn });
  const dlNew = await fetchFrozenSolutionPayload('@alice/isolated-pack@1.0.1', { requestFn });
  assert.equal(dlOld.payload.constraints[0].what, '执行要求 v1');
  assert.equal(dlNew.payload.constraints[0].what, '执行要求 v2（收紧边界）');
});

test('语义化版本与方案地址解析工具校验', () => {
  assert.equal(validSemver('1.0.0'), true);
  assert.equal(validSemver('2.15.8'), true);
  assert.equal(validSemver('01.0.0'), false);
  assert.equal(validSemver('v1.0.0'), false);
  assert.equal(suggestNextVersion('1.0.9', 'patch'), '1.0.10');
  assert.equal(suggestNextVersion('1.2.3', 'minor'), '1.3.0');
  assert.equal(suggestNextVersion('1.2.3', 'major'), '2.0.0');
  assert.deepEqual(parseSolutionAddress('@team-core/redis-lock@1.2.0'), {
    kind: 'ref',
    namespace: 'team-core',
    slug: 'redis-lock',
    version: '1.2.0',
  });
});
