import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createTraceRecorder, readRuleTrace, buildLineDiff, redactText } from '../lib/task/trace.js';
import { buildScaffoldBundle, runScaffoldChecks, executeScaffoldSteps } from '../lib/platform/bundle.js';
import { listenBridge } from '../lib/platform/bridge.js';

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
  } finally {
    await new Promise((resolve) => server.close(resolve));
    fs.rmSync(tmp, { recursive: true, force: true });
    if (prevHome === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = prevHome;
  }
});
