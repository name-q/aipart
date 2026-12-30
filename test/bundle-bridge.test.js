import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createTraceRecorder, readRuleTrace, buildLineDiff, redactText } from '../lib/task/trace.js';
import {
  applyPulledPack,
  buildRuleBundle,
  buildScaffoldBundle,
  executeScaffoldSteps,
  materializePackBundle,
  runScaffoldChecks,
} from '../lib/platform/bundle.js';
import { listenBridge } from '../lib/platform/bridge.js';
import { apply } from '../lib/project/files.js';
import { init } from '../lib/project/project.js';
import { normalizeRule, rules, saveRule } from '../lib/project/rules.js';
import { packageFor } from '../lib/project/packages.js';

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-hub-test-'));
  const previous = process.env.AIPART_HOME;
  process.env.AIPART_HOME = path.join(dir, '.home');
  try {
    return fn(dir);
  } finally {
    if (previous === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = previous;
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

test('trace recorder redacts secrets and stores conversation + diff', () => {
  const prevHome = process.env.AIPART_HOME;
  return withTempDir(async (root) => {
    process.env.AIPART_HOME = path.join(root, '.home');
    try {
      const rec = createTraceRecorder(root, {
        type: 'rule',
        description: '配置 token sk-1234567890abcdefghijklmnop 禁止硬编码',
        ai: 'claude',
        model: 'test-model',
      });
      rec.recordAsk({
        question: '是否渐进兼容存量页面？',
        options: [{ label: '渐进兼容' }],
        answer: '渐进兼容',
      });
      rec.recordEvent({
        type: 'write',
        path: 'src/http.ts',
        diff: buildLineDiff('src/http.ts', 'const a = 1;', 'const a = 2;\nconst k = "glpat-abcdef1234567890abcd";'),
      });
      const saved = rec.save({ ruleIds: ['rule-1'], summary: '统一请求层' });
      assert.equal(saved.schema, 'aipart-trace/v1');
      assert.ok(!JSON.stringify(saved).includes('sk-1234567890abcdefghijklmnop'));
      assert.ok(!JSON.stringify(saved).includes('glpat-abcdef1234567890abcd'));
      assert.equal(readRuleTrace(root, 'rule-1')?.conversation.length, 3);
      assert.ok(redactText('api_key="verysecretvalue123"').includes('[REDACTED]'));
    } finally {
      if (prevHome === undefined) delete process.env.AIPART_HOME;
      else process.env.AIPART_HOME = prevHome;
    }
  });
});

test('scaffold checks validate json fields, residual markers, and init .aipart', () => {
  return withTempDir((root) => {
    fs.writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'demo-app', private: true }));
    fs.writeFileSync(path.join(root, 'README.md'), '# demo-app');
    const bundle = buildScaffoldBundle(root, {
      repoUrl: 'https://gitlab.example.com/team/cra-seed.git',
      slug: 'cra-demo',
      projects: ['订单中心'],
    });
    assert.equal(bundle.kind, 'scaffold');
    assert.deepEqual(bundle.projects, ['订单中心']);

    const pass = runScaffoldChecks(root, [
      { kind: 'json_field', path: 'package.json', field: 'name', equals: '{{project_name}}' },
      { kind: 'file_not_contains', path: 'README.md', text: '__TEMPLATE__' },
    ], { project_name: 'demo-app' });
    assert.equal(pass.ok, true);

    const execRes = executeScaffoldSteps({
      id: 'demo-scaffold',
      steps: [
        { no: 1, type: 'ask' },
        { no: 2, type: 'pull_gitlab' },
        { no: 3, type: 'run_command', commands: ['node -e "process.exit(0)"'] },
        { no: 4, type: 'check', checks: [{ kind: 'file_exists', path: '.aipart' }, { kind: 'file_exists', path: 'AGENTS.md' }] },
      ],
    }, { targetDir: root, skipClone: true, answers: { project_name: 'demo-app' } });
    assert.equal(execRes.ok, true);
    assert.ok(fs.existsSync(path.join(root, '.aipart')));
    assert.equal(packageFor(root, '', 'demo-scaffold').status, 'landed');
  });
});

test('loopback bridge serves health and pairs platform URL', async () => {
  const prevHome = process.env.AIPART_HOME;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-bridge-'));
  process.env.AIPART_HOME = tmp;
  apply(tmp, init(tmp, 'claude', true));
  const pending = [];
  const { server, url } = await listenBridge({ port: 0, workspace: tmp, onRule(request) {
    pending.push(request);
    return { ok: true, queued: true };
  } });
  try {
    const h = await fetch(`${url}/v1/health`).then((r) => r.json());
    assert.equal(h.ok, true);
    assert.equal(h.service, 'aipart-bridge');

    const p = await fetch(`${url}/v1/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ platform_url: 'http://127.0.0.1:8080', api_token: 'tok_test' }),
    }).then((r) => r.json());
    assert.equal(p.ok, true);
    assert.equal(p.platform_url, 'http://127.0.0.1:8080');

    // 只交给终端确认，不能在收到请求时写规则或解包。
    const applyRes = await fetch(`${url}/v1/apply`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        pack: {
          id: 'FW-001',
          kind: 'rule',
          name: '统一请求实例',
          summary: '所有接口请求统一走公共封装客户端',
          version: '1.2.0',
          guide_md: '# 统一请求实例指引\n禁止裸调 axios',
          trace: {
            user_prompt: '把请求层收敛到公共实例',
            decisions: [{ id: 'D1', choice: '保留渐进迁移兼容层', reason: '不影响存量老页面' }],
          },
          changes: [{ target: 'src/api/client.ts', diff: '--- a/src/api/client.ts\n+++ b/src/api/client.ts\n@@ -1 +1 @@\n+export const http = {};' }],
          files: [{ path: 'src/api/client.ts', content: 'export const http = {};\n' }],
        },
      }),
    });
    assert.equal(applyRes.status, 202);
    assert.equal((await applyRes.json()).queued, true);
    assert.equal(pending[0].ruleId, 'FW-001');
    assert.match(pending[0].description, /禁止裸调 axios/);
    assert.deepEqual(rules(tmp), []);
    assert.equal(fs.existsSync(path.join(tmp, '.aipart-packs')), false);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = prevHome;
  }
});

test('旧包按完整正文去重，规则和经验共用来源；新包优先用原始 ID', () => {
  withTempDir((root) => {
    const id = 'rule-6a618d23006382914225b533fc6d7f3d';
    const name = '禁止使用 eval';
    const summary = '禁止直接或间接使用 eval';
    const pack = { id, kind: 'rule', name, summary, guide_md: `# ${name}\n\n${summary}\n\n决定 · 使用 ESLint` };
    assert.throws(() => applyPulledPack(root, pack), /init/);
    assert.equal(fs.existsSync(path.join(root, '.aipart')), false);
    apply(root, init(root, 'claude', true));
    assert.throws(() => applyPulledPack(root, pack), /交互终端/);
    const rule = normalizeRule({ id: 'local-id', title: name, content: summary, status: 'landed' });
    apply(root, [saveRule(root, rule)]);
    assert.equal(applyPulledPack(root, pack).id, rule.id);
    const independent = { ...pack, trace: { rule_id: 'independent' } };
    assert.equal(applyPulledPack(root, independent, { onRule: (request) => request.ruleId }), 'independent');
    const different = { ...pack, summary: '另一条正文', guide_md: `# ${name}\n\n${summary}\n\n新增限制` };
    const received = applyPulledPack(root, different, { onRule: (request) => request });
    assert.match(received.description, /新增限制/);
    const roundtrip = buildRuleBundle(root, rule.id, { projects: ['demo-project'] });
    assert.deepEqual(roundtrip.projects, ['demo-project']);
    assert.equal(roundtrip.trace.rule_id, rule.id);
    assert.equal(applyPulledPack(root, { ...different, trace: roundtrip.trace }).duplicate, true);
    const expId = id.replace('rule-', 'exp-');
    apply(root, [saveRule(root, { ...rule, id: expId })]);
    assert.equal(applyPulledPack(root, different).id, expId);
  });
});

test('applyPulledPack materializes scaffold sample files and .aipart in local mode', () => {
  return withTempDir((root) => {
    const res = applyPulledPack(
      root,
      {
        id: 'TPL-CRA',
        kind: 'scaffold',
        name: 'Create React App 企业前端脚手架',
        gitlab_tags: [{ name: 'cra-5.1-demo', latest: true }],
        guide_md: '# CRA 指引',
        files: [
          { path: 'sample/package.json', content: '{"name":"{{project_name}}","private":true}\n' },
        ],
        steps: [],
      },
      { targetDir: root, skipClone: true, answers: { project_name: 'my-cra-demo' } },
    );
    assert.equal(res.ok, true);
    assert.ok(fs.existsSync(path.join(root, '.aipart')));
    assert.ok(fs.existsSync(path.join(root, '.aipart-packs', 'TPL-CRA', 'aipart-scaffold.json')));
    const unpacked = materializePackBundle(root, { id: 'EXP-TEST', kind: 'exp', name: '复盘案例', guide_md: '# 复盘' });
    assert.equal(unpacked.safeId, 'EXP-TEST');
    const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
    assert.equal(pkg.name, 'my-cra-demo');
    assert.equal(packageFor(root, '', 'TPL-CRA').version, 'cra-5.1-demo');
    assert.equal(packageFor(root, '', 'TPL-CRA').kind, 'scaffold');
  });
});

test('脚手架先克隆后解包，并把平台 ID 和选定 Tag 写入项目数据库', () => {
  withTempDir((root) => {
    const repo = path.join(root, 'template');
    fs.mkdirSync(repo);
    fs.writeFileSync(path.join(repo, 'package.json'), '{"name":"template"}\n');
    const git = (...args) => {
      const res = spawnSync('git', args, { cwd: repo, encoding: 'utf8' });
      assert.equal(res.status, 0, res.stderr);
    };
    git('init');
    git('add', 'package.json');
    git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test', 'commit', '-m', 'fixture');
    git('tag', 'seed-v2');
    const target = path.join(root, 'app');
    const pack = { id: 'template-pack', kind: 'scaffold', name: 'Template', gitlab_tags: [{ name: 'seed-v2' }], steps: [
      { no: 1, type: 'pull_gitlab', repo },
      { no: 2, type: 'run_command', commands: [] },
      { no: 3, type: 'check', checks: [{ kind: 'file_exists', path: '.aipart' }] },
    ] };
    assert.equal(applyPulledPack(root, pack, { targetDir: target, instance: 'https://example.test' }).ok, true);
    const entry = packageFor(target, 'https://example.test', pack.id);
    assert.equal(entry.version, 'seed-v2');
    assert.equal(entry.status, 'landed');
    assert.equal(fs.existsSync(path.join(target, '.aipart-packs', pack.id, 'manifest.json')), true);
    assert.equal(fs.existsSync(path.join(target, '.git')), false);
    assert.throws(() => executeScaffoldSteps({ ...pack, steps: [{ type: 'check', checks: ['missing.txt'] }] },
      { targetDir: target, instance: 'https://example.test', tag: 'seed-v3' }), /脚手架检查未通过/);
    const failed = packageFor(target, 'https://example.test', pack.id);
    assert.equal(failed.status, 'failed');
    assert.equal(failed.version, 'seed-v2');
    assert.equal(failed.requestedVersion, 'seed-v3');
  });
});
