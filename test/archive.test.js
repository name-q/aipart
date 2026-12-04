import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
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
  // 依赖目录和 .git 里的路径直接跳过，不退回整份档案。
  assert.deepEqual(
    normalizeArchive({
      summary: 'x',
      files: ['package.json', 'node_modules/@mcd/eslint-plugin-rules/dist', '.git/config'],
      checks: [{ tool: 'ESLint', files: ['eslint.config.js', 'node_modules/x/index.js'] }],
    }),
    {
      files: ['package.json'],
      summary: 'x',
      checks: [{ tool: 'ESLint', stages: [], files: ['eslint.config.js'] }],
    },
  );
  assert.throws(
    () => normalizeArchive({ summary: 'x', files: ['ok'], checks: [{}] }),
    /工具名/,
  );
});
