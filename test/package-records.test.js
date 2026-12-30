import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { applyPulledPack } from '../lib/platform/bundle.js';
import { installed, linksFor } from '../lib/platform/rule-versions.js';
import { apply } from '../lib/project/files.js';
import { packageFor, packages } from '../lib/project/packages.js';
import { init } from '../lib/project/project.js';
import { rules } from '../lib/project/rules.js';
import { runTask } from '../lib/task/session.js';
import { fakeClaude } from './fixtures/fake-claude.js';

const instance = 'https://example.test';

for (const outcome of ['failed', 'unfinished']) test(`平台规则 ${outcome} 时保留 ID，对齐成功才记版本；项目复制后仍有关联`, async (t) => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-packages-')));
  const previous = { PATH: process.env.PATH, AIPART_HOME: process.env.AIPART_HOME };
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  process.env.AIPART_HOME = path.join(root, '.home');
  process.env.PATH = fakeClaude(root, { [outcome]: true }) + path.delimiter + previous.PATH;
  apply(root, init(root, 'claude', true));
  const pack = { id: 'upstream-rule', kind: 'rule', name: '禁止执行字符串', summary: '避免动态执行字符串',
    version: '1.0.0', trace: { rule_id: 'stable-rule-id' } };
  const result = await applyPulledPack(root, pack, { instance, onRule: (source) => runTask(root, {
    ai: 'claude', model: 'test-model', type: 'rule', description: source.description, source, access: 'full',
  }) });
  assert.equal(result.notSaved, true);
  const [pending] = rules(root);
  assert.equal(pending.id, pack.trace.rule_id);
  assert.deepEqual(pending.sourceIds, [pack.id]);
  assert.equal(pending.status, outcome === 'failed' ? 'failed' : 'pending');
  const entry = packageFor(root, instance, pack.id);
  assert.equal(entry.localRuleId, pending.id);
  assert.equal(entry.sourceRuleId, pack.trace.rule_id);
  assert.equal(entry.requestedVersion, pack.version);
  assert.equal(entry.version, null);
  assert.equal(entry.status, pending.status);
  assert.deepEqual(linksFor(root, instance, pending.id), []);
  const retry = applyPulledPack(root, pack, { instance, onRule: (source) => source });
  assert.equal(retry.target.id, pending.id);
  fakeClaude(root);
  await runTask(root, { ai: 'claude', model: 'test-model', type: 'reconcile', access: 'full' });
  const [landed] = rules(root);
  assert.equal(landed.status, 'landed');
  assert.equal(landed.id, pending.id);
  assert.equal(packageFor(root, instance, pack.id).version, pack.version);
  assert.equal(packageFor(root, instance, pack.id).status, 'landed');
  assert.deepEqual(linksFor(root, instance, landed.id), [installed(landed, pack)]);
  const copy = path.join(root, 'copy');
  fs.mkdirSync(copy);
  fs.copyFileSync(path.join(root, '.aipart'), path.join(copy, '.aipart'));
  process.env.AIPART_HOME = path.join(root, 'other-home');
  assert.deepEqual(packages(copy), packages(root));
  assert.equal(rules(copy)[0].id, landed.id);
  assert.deepEqual(linksFor(copy, instance, landed.id), [installed(landed, pack)]);
});
