import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { apply } from '../lib/files.js';
import {
  archiveEdits,
  archiveState,
  normalizeArchive,
  readArchive,
} from '../lib/archive.js';
import { init } from '../lib/project.js';

function repo(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-archive-')),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-q');
  git('config', 'user.email', 'test@example.com');
  git('config', 'user.name', 'test');
  fs.writeFileSync(path.join(root, 'package.json'), '{}');
  fs.writeFileSync(path.join(root, 'other.txt'), 'a');
  git('add', '.');
  git('commit', '-qm', 'init');
  apply(root, init(root, 'openai'));
  return { root, git };
}

test('档案按 AI 列出的文件判断是否过期', (t) => {
  const { root, git } = repo(t);
  const archive = normalizeArchive({
    commit: git('rev-parse', 'HEAD'),
    files: ['package.json'],
    summary: '测试项目',
    checks: [{ tool: 'ESLint', stages: ['code'], files: ['.eslintrc.js'] }],
  });
  apply(root, archiveEdits(root, archive));
  assert.equal(readArchive(root).checks[0].tool, 'ESLint');
  assert.equal(archiveState(root, readArchive(root)).state, 'fresh');
  fs.writeFileSync(path.join(root, 'other.txt'), 'b');
  assert.equal(archiveState(root, readArchive(root)).state, 'fresh');
  fs.writeFileSync(path.join(root, 'package.json'), '{"a":1}');
  const stale = archiveState(root, readArchive(root));
  assert.equal(stale.state, 'stale');
  assert.deepEqual(stale.changed, ['package.json']);
});

test('没有档案、提交不存在或不是仓库时给出对应状态', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-noarchive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  assert.equal(archiveState(root, null).state, 'missing');
  const unknown = normalizeArchive({
    commit: 'abcdef1',
    files: ['package.json'],
    summary: '测试',
  });
  assert.equal(archiveState(root, unknown).state, 'unchecked');
});

test('拒绝无效的档案路径和内容', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-badarchive-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const value of [
    [],
    {},
    { summary: 'x', files: ['../secret'] },
    { summary: 'x', files: ['.git/config'] },
    { summary: 'x', commit: 'not-a-hash' },
  ])
    assert.throws(() => normalizeArchive(value));
  assert.throws(
    () => normalizeArchive({ summary: 'x', files: ['ok'], checks: [{}] }),
    /工具名/,
  );
});
