import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
import { rules } from '../lib/project/rules.js';

function withTempDir(fn) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-hub-test-'));
  try {
    return fn(dir);
  } finally {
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
      steps: [
        { no: 1, type: 'ask' },
        { no: 2, type: 'pull_gitlab' },
        { no: 3, type: 'run_command', commands: ['node -e "process.exit(0)"'] },
        { no: 4, type: 'check', checks: [{ kind: 'file_exists', path: '.aipart' }, { kind: 'file_exists', path: 'AGENTS.md' }] },
      ],
    }, { targetDir: root, skipClone: true, answers: { project_name: 'demo-app' } });
    assert.equal(execRes.ok, true);
    assert.ok(fs.existsSync(path.join(root, '.aipart')));
  });
});

test('loopback bridge serves health and pairs platform URL', async () => {
  const prevHome = process.env.AIPART_HOME;
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-bridge-'));
  process.env.AIPART_HOME = tmp;
  const { server, url } = await listenBridge({ port: 0, workspace: tmp });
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

    // 验证通过桥接 /v1/apply 下发老员工经验规则包时真实写入 .aipart-packs 与 .aipart SQLite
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
    }).then((r) => r.json());
    assert.equal(applyRes.ok, true);
    assert.equal(applyRes.id, 'FW-001');
    assert.ok(fs.existsSync(path.join(tmp, '.aipart')));
    assert.ok(fs.existsSync(path.join(tmp, '.aipart-packs', 'FW-001', 'GUIDE.md')));
    assert.ok(fs.existsSync(path.join(tmp, '.aipart-packs', 'FW-001', 'trace.json')));

    const savedRules = rules(tmp);
    assert.equal(savedRules.length, 1);
    assert.equal(savedRules[0].id, 'FW-001');
    assert.equal(savedRules[0].status, 'landed');

    // 且从该工程反向打包 buildRuleBundle 也能完整读出
    const roundtrip = buildRuleBundle(tmp, 'FW-001', { projects: ['RGM-Boss'] });
    assert.equal(roundtrip.name, '统一请求实例');
    assert.deepEqual(roundtrip.projects, ['RGM-Boss']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = prevHome;
  }
});

test('applyPulledPack materializes scaffold sample files and .aipart in local mode', () => {
  return withTempDir((root) => {
    const res = applyPulledPack(
      root,
      {
        id: 'TPL-CRA',
        kind: 'scaffold',
        name: 'Create React App 企业前端脚手架',
        gitlab_tags: [{ name: 'cra-5.1-mcd', latest: true }],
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
  });
});
