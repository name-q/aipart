import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { apply } from '../lib/project/files.js';
import {
  archiveEdits,
  archiveState,
  baseFiles,
  normalizeArchive,
  readArchive,
  refreshEdits,
} from '../lib/project/archive.js';
import { init } from '../lib/project/project.js';

function fixture(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-archive-')),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  apply(root, init(root, 'openai'));
  return root;
}

test('档案只认具体存在的基础文件，内容变了才算有改动', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'manifest.txt'), '{}');
  fs.mkdirSync(path.join(root, 'hooks'));
  fs.writeFileSync(path.join(root, 'hooks/pre-commit'), 'run checks');
  fs.writeFileSync(path.join(root, 'page.txt'), 'a');
  const archive = normalizeArchive({
    files: ['manifest.txt', 'hooks/', 'missing.yml'],
    summary: '测试项目',
    checks: [{ tool: 'lint', stages: ['code', 'x'], files: ['hooks/pre-commit'] }],
  });
  assert.deepEqual(archive.checks[0].stages, ['code']);
  apply(root, archiveEdits(root, archive));
  const saved = readArchive(root);
  // 目录和不存在的文件不算基础文件；检查项登记的配置文件并进来。
  assert.deepEqual(saved.files, ['manifest.txt', 'hooks/pre-commit']);
  assert.deepEqual(
    saved.dropped.map((item) => [item.path, item.reason]),
    [
      ['hooks', 'directory'],
      ['missing.yml', 'missing'],
    ],
  );
  assert.equal(saved.legacy, false);
  assert.equal(archiveState(root, saved).state, 'fresh');

  fs.writeFileSync(path.join(root, 'page.txt'), 'b');
  assert.equal(archiveState(root, saved).state, 'fresh');
  fs.writeFileSync(path.join(root, 'hooks/pre-commit'), 'run other checks');
  assert.deepEqual(archiveState(root, saved), {
    state: 'changed',
    changed: ['hooks/pre-commit'],
  });

  // 只把 AI 自己改的文件记成新基准，用户改过的照样算改动。
  fs.writeFileSync(path.join(root, 'manifest.txt'), '{"a":1}');
  apply(root, refreshEdits(root, saved, ['manifest.txt']));
  assert.deepEqual(archiveState(root, readArchive(root)).changed, ['hooks/pre-commit']);
  apply(root, refreshEdits(root, readArchive(root)));
  assert.equal(archiveState(root, readArchive(root)).state, 'fresh');
});

test('没有档案、旧版档案和无效内容', (t) => {
  const root = fixture(t);
  assert.equal(archiveState(root, null).state, 'missing');
  // 旧版档案没有 dropped 字段，没经过基础文件的验证。
  assert.equal(
    archiveState(root, { files: ['src'], hashes: {}, checks: [], legacy: true }).state,
    'outdated',
  );
  for (const value of [[], {}, { summary: 'x', files: ['../secret'] }])
    assert.throws(() => normalizeArchive(value));
  assert.deepEqual(
    normalizeArchive({
      summary: 'x',
      files: ['manifest.txt', '.git/config'],
      checks: [{ tool: 'lint', files: ['lint.config', '.aipart'] }],
    }),
    {
      files: ['manifest.txt'],
      summary: 'x',
      checks: [{ tool: 'lint', stages: [], files: ['lint.config'] }],
    },
  );
  assert.throws(
    () => normalizeArchive({ summary: 'x', files: ['ok'], checks: [{}] }),
    /工具名/,
  );
});

test('基础文件按项目的忽略规则验证，不依赖任何框架的目录名', (t) => {
  const root = fixture(t);
  const git = (...args) => spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (git('init', '-q').status !== 0) return t.skip('没有 git');
  fs.writeFileSync(path.join(root, '.gitignore'), 'deps/\n*.log\n');
  fs.mkdirSync(path.join(root, 'deps/some-lib'), { recursive: true });
  fs.writeFileSync(path.join(root, 'deps/some-lib/config.json'), '{}');
  fs.writeFileSync(path.join(root, 'debug.log'), 'x');
  fs.writeFileSync(path.join(root, 'lint.json'), '{}');
  const { kept, dropped } = baseFiles(root, [
    'lint.json',
    'deps/some-lib/config.json',
    'debug.log',
  ]);
  assert.deepEqual(kept, ['lint.json']);
  assert.deepEqual(
    dropped.map((item) => [item.path, item.reason]),
    [
      ['deps/some-lib/config.json', 'ignored'],
      ['debug.log', 'ignored'],
    ],
  );
});
