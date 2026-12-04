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
  normalizeArchive,
  readArchive,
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

test('档案按 AI 列出的文件内容判断是否过期，未提交的改动也算', (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  fs.mkdirSync(path.join(root, '.husky'));
  fs.writeFileSync(path.join(root, '.husky/pre-commit'), 'npx lint-staged');
  fs.writeFileSync(path.join(root, 'other.txt'), 'a');
  const archive = normalizeArchive({
    files: ['package.json', '.husky/', 'missing.yml'],
    summary: '测试项目',
    checks: [{ tool: 'ESLint', stages: ['code', 'x'], files: ['package.json'] }],
  });
  assert.deepEqual(archive.files, ['package.json', '.husky', 'missing.yml']);
  assert.deepEqual(archive.checks[0].stages, ['code']);
  apply(root, archiveEdits(root, archive));
  const saved = readArchive(root);
  assert.equal(saved.hashes['missing.yml'], null);
  assert.equal(archiveState(root, saved).state, 'fresh');

  fs.writeFileSync(path.join(root, 'other.txt'), 'b');
  assert.equal(archiveState(root, saved).state, 'fresh');
  fs.writeFileSync(path.join(root, '.husky/pre-commit'), 'npm test');
  assert.deepEqual(archiveState(root, saved), {
    state: 'stale',
    changed: ['.husky'],
  });
  fs.writeFileSync(path.join(root, '.husky/pre-commit'), 'npx lint-staged');
  fs.writeFileSync(path.join(root, 'missing.yml'), 'on: push');
  assert.deepEqual(archiveState(root, saved).changed, ['missing.yml']);
});

test('没有档案时给出对应状态，拒绝无效的路径和内容', () => {
  assert.equal(archiveState('/', null).state, 'missing');
  for (const value of [
    [],
    {},
    { summary: 'x', files: ['../secret'] },
  ])
    assert.throws(() => normalizeArchive(value));
  // .git 和 .aipart 里的路径直接跳过，不退回整份档案。
  assert.deepEqual(
    normalizeArchive({
      summary: 'x',
      files: ['package.json', '.git/config', 'vendor/lib'],
      checks: [{ tool: 'lint', files: ['lint.config', '.aipart'] }],
    }),
    {
      files: ['package.json', 'vendor/lib'],
      summary: 'x',
      checks: [{ tool: 'lint', stages: [], files: ['lint.config'] }],
    },
  );
  assert.throws(
    () => normalizeArchive({ summary: 'x', files: ['ok'], checks: [{}] }),
    /工具名/,
  );
});

test('保存档案时按项目的忽略规则去掉不是项目自己维护的路径', (t) => {
  const root = fixture(t);
  const git = (...args) =>
    spawnSync('git', args, { cwd: root, encoding: 'utf8' });
  if (git('init', '-q').status !== 0) return t.skip('没有 git');
  // 用任意名字的目录，不依赖某个语言或框架的约定。
  fs.writeFileSync(path.join(root, '.gitignore'), 'deps/\nbuild-out/\n*.log\n');
  fs.mkdirSync(path.join(root, 'deps/some-lib/dist'), { recursive: true });
  fs.writeFileSync(path.join(root, 'deps/some-lib/dist/index.js'), 'a');
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config/lint.json'), '{}');
  fs.writeFileSync(path.join(root, 'config/debug.log'), 'x');
  fs.writeFileSync(path.join(root, 'manifest.txt'), '1');
  const archive = normalizeArchive({
    summary: 'x',
    files: ['manifest.txt', 'deps/some-lib/dist', 'build-out', 'config'],
    checks: [{ tool: 'lint', files: ['config/lint.json', 'deps/some-lib/dist/index.js'] }],
  });
  apply(root, archiveEdits(root, archive));
  const saved = readArchive(root);
  assert.deepEqual(saved.files, ['manifest.txt', 'config']);
  assert.deepEqual(saved.checks[0].files, ['config/lint.json']);

  // 目录指纹只算项目自己的文件：被忽略的日志变了不算过期，配置变了才算。
  fs.writeFileSync(path.join(root, 'config/debug.log'), 'changed');
  fs.writeFileSync(path.join(root, 'deps/some-lib/dist/index.js'), 'b');
  assert.equal(archiveState(root, saved).state, 'fresh');
  fs.writeFileSync(path.join(root, 'config/lint.json'), '{"a":1}');
  assert.deepEqual(archiveState(root, saved).changed, ['config']);
});
