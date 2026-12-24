import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { clearApiCredential, useApiKey } from '../lib/ai/api-client.js';
import { headlessArgs } from '../lib/ai/claude-headless.js';
import { inspectWorkspace, runRepair } from '../lib/task/repair.js';

const run = {
  repo_url: 'https://git.example.com/team/orders', branch: 'main', commit_sha: null,
  findings: [{ path: 'app.js', line: null, suggestion: 'run_command should not run' }],
};

function workspace(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'repair-task-')));
  fs.writeFileSync(path.join(root, 'app.js'), 'before');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('核对仓库、分支、版本和工作区内可读文件，不展示远端凭据', (t) => {
  const root = workspace(t);
  const git = (...args) => execFileSync('git', args, { cwd: root });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', 'https://user:token@git.example.com/team/orders.git');
  fs.symlinkSync('app.js', path.join(root, 'link'));
  const info = inspectWorkspace(root, run);
  assert.equal(info.matched, true);
  assert.equal(info.changed, true);
  assert.deepEqual(info.remotes, ['git.example.com/team/orders']);
  assert.deepEqual(info.missing, []);
  const paths = ['link', '../escape', '.git/config', 'moved.js'];
  const other = inspectWorkspace(root, { ...run, branch: 'dev', findings: paths.map((path) => ({ path })) });
  assert.equal(other.matched, false);
  assert.deepEqual(other.missing, paths);
  assert.equal(inspectWorkspace(root, { ...run, repo_url: null }).matched, false);
});

function model(t, calls) {
  useApiKey('deepseek', 'test', 'http://127.0.0.1:8000');
  t.after(() => clearApiCredential('deepseek'));
  const requests = [];
  t.mock.method(globalThis, 'fetch', async (_, init) => {
    requests.push(JSON.parse(init.body));
    const [name, args] = calls.shift();
    const tool_calls = [{ id: 't' + requests.length, function: { name, arguments: JSON.stringify(args) } }];
    return Response.json({ choices: [{ message: { tool_calls } }] });
  });
  return requests;
}

const read = ['read_file', { path: 'app.js' }];
const write = ['write_file', { path: 'app.js', content: 'after' }];
const submit = ['submit', { receipt: { summary: 'done', unfinished: [], files: ['not-written.js'] } }];
const task = { ai: 'deepseek', model: 'test', description: run, type: 'repair' };

test('修复只写已读文件，检查可修复其他文件，两者均禁用命令', async (t) => {
  const root = workspace(t);
  const command = ['run_command', { command: 'touch forbidden' }];
  const other = 'other.js';
  fs.writeFileSync(path.join(root, other), 'before');
  const requests = model(t, [command, write, read, write, submit, command, submit,
    ['search', { query: 'before' }], ['read_file', { path: other }],
    ['write_file', { path: other, content: 'after' }], submit]);
  const approvals = [];
  const result = await runRepair(root, { ...task, confirm: (action) => approvals.push(action) });
  assert.deepEqual(approvals.map((a) => a.path), ['app.js']);
  assert.deepEqual(result.receipt.files, ['app.js']);
  assert.deepEqual(result.receipt.unfinished, []);
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'after');
  fs.writeFileSync(path.join(root, 'app.js'), 'user edits');
  const checked = await runRepair(root, { ...task, type: 'repair-check', confirm: (action) => approvals.push(action) });
  assert.deepEqual(checked.receipt.files, [other]);
  assert.deepEqual(approvals.map((a) => a.path), ['app.js', other]);
  assert.equal(fs.readFileSync(path.join(root, other), 'utf8'), 'after');
  assert.equal(fs.readFileSync(path.join(root, 'app.js'), 'utf8'), 'user edits');
  assert.equal(fs.existsSync(path.join(root, 'forbidden')), false);
  assert.ok(requests.every((r) => !r.tools.some((tool) => tool.function.name === 'run_command')));
  assert.ok(requests.at(-1).tools.some((tool) => tool.function.name === 'write_file'));
  assert.ok(!JSON.stringify(requests).includes(run.repo_url));
});

test('拒绝写入后即使模型声称成功也保留未完成项', async (t) => {
  const root = workspace(t);
  model(t, [read, write, submit]);
  const result = await runRepair(root, { ...task, confirm: () => false });
  assert.match(result.receipt.unfinished[0], /app.js/);
});

test('允许后续写入也不能把未读文件的修改算作成功', async (t) => {
  const root = workspace(t);
  model(t, [read, write, ['write_file', { path: 'other.js', content: 'after' }], submit]);
  const result = await runRepair(root, { ...task, confirm: () => 'always' });
  assert.match(result.receipt.unfinished[0], /other.js/);
  assert.equal(fs.existsSync(path.join(root, 'other.js')), false);
});

test('确认期间发生的外部修改不被覆盖', async (t) => {
  const root = workspace(t);
  model(t, [read, write, submit]);
  const file = path.join(root, 'app.js');
  const result = await runRepair(root, { ...task, confirm: () => {
    fs.writeFileSync(file, 'user edits');
    return true;
  } });
  assert.deepEqual(result.receipt.files, []);
  assert.match(result.receipt.unfinished[0], /app.js/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'user edits');
});

test('巡检只让 Claude Code 处理文本，不开放原生工具或命令行传递源码', () => {
  const args = headlessArgs({ textOnly: true, prompt: 'source', access: 'full' });
  assert.equal(args[args.indexOf('--tools') + 1], '');
  assert.ok(args.includes('--strict-mcp-config'));
  assert.ok(!args.includes('--dangerously-skip-permissions'));
  assert.ok(!args.includes('source'));
});
