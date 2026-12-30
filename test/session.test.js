import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

import { fakeClaude } from './fixtures/fake-claude.js';

const cli = fileURLToPath(new URL('../bin/aipart.js', import.meta.url));

function setup(t, options) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-session-')),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = fakeClaude(root, options);
  const env = {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: bin + path.delimiter + process.env.PATH,
      AIPART_HOME: path.join(root, '.home'),
    },
  };
  const raw = (...args) => spawnSync(process.execPath, [cli, ...args], env);
  const call = (...args) => {
    const result = raw(...args);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  const calls = () => {
    const file = path.join(root, 'calls.log');
    const list = fs.existsSync(file)
      ? fs.readFileSync(file, 'utf8').trim().split('\n')
      : [];
    fs.rmSync(file, { force: true });
    return list;
  };
  return { root, raw, call, calls };
}

test('init 分三步单独运行，每一步只拿到上一步的结果', (t) => {
  const { root, call, calls } = setup(t);
  const out = call('init', '--ai', 'claude', '--yes', '--full-access');
  assert.deepEqual(calls(), ['analyze', 'docs', 'checks']);
  assert.match(out, /第 1\/3 步 · 分析项目/);
  assert.match(out, /第 3\/3 步 · 整理检查和规则/);
  const state = JSON.parse(call('check', '--json'));
  assert.equal(state.rules.length, 1);
  assert.equal(state.rules[0].title, '初始规则');
  assert.equal(state.archive.summary, '测试项目');
  assert.deepEqual(state.issues, []);
  // 每一步的回执读完就删，个人目录里不留 tasks。
  const home = path.join(root, '.home', 'projects');
  for (const dir of fs.readdirSync(home))
    assert.equal(fs.existsSync(path.join(home, dir, 'tasks')), false);
  const agents = fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8');
  assert.doesNotMatch(agents, /待补充|aipart:/);
});

test('新规则在档案有效时只开一步，对齐时每条规则单独落实', (t) => {
  const { call, raw, calls } = setup(t);
  call('init', '--ai', 'claude', '--yes', '--full-access');
  calls();

  call('ask', '禁止定义 event 方法', '--yes', '--full-access');
  assert.deepEqual(calls(), ['plan', 'land']);
  let state = JSON.parse(call('check', '--json'));
  assert.deepEqual(
    state.rules.map((rule) => rule.title).sort(),
    ['初始规则', '禁止定义 event 方法'].sort(),
  );
  const planned = state.rules.find((rule) => rule.title === '禁止定义 event 方法');
  assert.deepEqual(planned.stages, { code: 'error', commit: 'warn' });
  assert.equal(planned.status, 'landed');
  assert.equal(planned.notes.ci, '没有流水线');

  for (const rule of state.rules) call('disable', rule.id);
  const pending = raw('check', '--json');
  assert.equal(pending.status, 1);
  assert.equal(
    JSON.parse(pending.stdout).issues.filter((item) =>
      item.startsWith('待落地'),
    ).length,
    2,
  );

  call('sync', '--yes', '--full-access');
  assert.deepEqual(calls(), ['land', 'land']);
  state = JSON.parse(call('check', '--json'));
  for (const rule of state.rules) {
    assert.equal(rule.status, 'landed');
    assert.equal(rule.enabled, false);
  }
  assert.deepEqual(
    state.rules.find((rule) => rule.id === planned.id).stages,
    { code: 'error', commit: 'warn' },
  );
  assert.deepEqual(state.issues, []);

  const [first, second] = state.rules;
  call('enable', first.id, '--yes', '--full-access');
  assert.deepEqual(calls(), ['land']);
  state = JSON.parse(call('check', '--json'));
  assert.equal(state.rules.find((rule) => rule.id === first.id).enabled, true);
  assert.equal(state.rules.find((rule) => rule.id === second.id).enabled, false);
  assert.deepEqual(state.issues, []);

  const id = first.id;
  call('enable', id, 'commit', 'error');
  state = JSON.parse(raw('check', '--json').stdout);
  const raised = state.rules.find((rule) => rule.id === id);
  assert.equal(raised.stages.commit, 'error');
  assert.equal(raised.status, 'pending');
});

test('中途失败后重新运行，从没完成的那一步继续', (t) => {
  const { root, raw, call, calls } = setup(t, { failOn: 'docs' });
  const first = raw('init', '--ai', 'claude', '--yes', '--full-access');
  assert.equal(first.status, 1);
  assert.match(first.stderr, /模拟中断/);
  assert.deepEqual(calls(), ['analyze', 'docs']);
  assert.equal(JSON.parse(raw('check', '--json').stdout).archive.summary, '测试项目');

  fs.writeFileSync(path.join(root, 'recovered'), '');
  const second = call('init', '--ai', 'claude', '--yes', '--full-access');
  assert.match(second, /分析项目（上次已完成）/);
  assert.deepEqual(calls(), ['docs', 'checks']);
  assert.deepEqual(JSON.parse(call('check', '--json')).issues, []);
});

test('AI 没有写回执时保留骨架并提示重试', (t) => {
  const { root, raw } = setup(t, { write: false });
  const result = raw('init', '--ai', 'claude', '--yes', '--full-access');
  assert.equal(result.status, 1);
  assert.match(result.stderr, /没有写回执/);
  assert.ok(fs.existsSync(path.join(root, 'AGENTS.md')));
  const state = JSON.parse(raw('check', '--json').stdout);
  assert.equal(state.rules.length, 0);
});

test('新规则和已有规则重复时不新建，同一件事时修改原规则，冲突时不改动', (t) => {
  const { root, call, raw, calls } = setup(t);
  call('init', '--ai', 'claude', '--yes', '--full-access');
  calls();
  let state = JSON.parse(call('check', '--json'));
  const initial = state.rules[0];
  assert.equal(initial.no, 1, '第一条规则的序号是 1');

  // 重复：不新建规则，也不落实。
  const same = call('ask', '同上 #1', '--yes', '--full-access');
  assert.deepEqual(calls(), ['plan']);
  assert.match(same, /这条约定已经有了/);
  assert.match(same, /已有规则 #1/);
  state = JSON.parse(call('check', '--json'));
  assert.equal(state.rules.length, 1);

  // 同一件事：修改原规则，编号和序号不变。
  call('ask', '改 #1 提交时也阻断', '--yes', '--full-access');
  assert.deepEqual(calls(), ['plan', 'land']);
  state = JSON.parse(call('check', '--json'));
  assert.equal(state.rules.length, 1);
  assert.equal(state.rules[0].id, initial.id);
  assert.equal(state.rules[0].no, 1);
  assert.equal(state.rules[0].content, '改 #1 提交时也阻断');

  // 冲突：非交互时不改动，退出码为 1，留给人决定。
  const conflict = raw('ask', '例外 #1 src/legacy 允许', '--yes', '--full-access');
  assert.equal(conflict.status, 1);
  assert.deepEqual(calls(), ['plan']);
  assert.match(conflict.stdout, /和已有规则冲突/);
  assert.equal(JSON.parse(call('check', '--json')).rules.length, 1);

  // 新约定：正常新建，序号接着往后排。
  call('ask', '禁止定义 event 方法', '--yes', '--full-access');
  state = JSON.parse(call('check', '--json'));
  assert.deepEqual(state.rules.map((rule) => rule.no), [1, 2]);

  // 停用的规则被重新提出时，修改原规则并重新启用。
  call('disable', '1');
  call('ask', '改 #1 重新启用', '--yes', '--full-access');
  state = JSON.parse(call('check', '--json'));
  assert.equal(state.rules.find((rule) => rule.no === 1).enabled, true);
  assert.equal(state.rules.length, 2);

  // 可以用序号开关规则。
  call('disable', '2');
  state = JSON.parse(raw('check', '--json').stdout);
  assert.equal(state.rules.find((rule) => rule.no === 2).enabled, false);

  // 本机 Claude Code 拿到的规则详情文件放在项目外，项目里没有多出文件。
  assert.ok(!fs.readdirSync(root).some((name) => name.endsWith('-rules.json')));
});

test('平台规则确认后登记来源，中断保留待落地记录，重试沿用同一 ID', async (t) => {
  const { root, call, calls } = setup(t, { failOn: 'land' });
  call('init', '--ai', 'claude', '--yes', '--full-access');
  calls();
  const { main } = await import('../lib/cli/main.js');
  const { rules } = await import('../lib/project/rules.js');
  const { packageFor } = await import('../lib/project/packages.js');
  const previous = { PATH: process.env.PATH, AIPART_HOME: process.env.AIPART_HOME };
  process.env.PATH = path.join(root, 'bin') + path.delimiter + previous.PATH;
  process.env.AIPART_HOME = path.join(root, '.home');
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  let pack = { id: 'rule-' + 'a'.repeat(32), name: '禁止使用 eval', summary: '禁止执行字符串代码', trace: { rule_id: 'from-platform' } };
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: pack }));
  const output = [];
  t.mock.method(console, 'log', (line) => output.push(line));
  t.mock.method(console, 'error', () => {});
  const send = () => main(['apply', pack.id, '--target', root, '--url', 'https://example.test', '--yes', '--full-access', '--json']);
  await assert.rejects(send(), /模拟中断/);
  assert.deepEqual(calls(), ['plan', 'land']);
  assert.equal(rules(root).length, 2);
  assert.equal(rules(root)[1].id, 'from-platform');
  assert.equal(rules(root)[1].status, 'pending');
  assert.deepEqual(rules(root)[1].sourceIds, [pack.id]);
  assert.equal(packageFor(root, 'https://example.test', pack.id).status, 'pending');
  fs.writeFileSync(path.join(root, 'recovered'), '');
  await send();
  assert.deepEqual(calls(), ['land']);
  assert.deepEqual(JSON.parse(output.join('\n')), { ok: true, id: 'from-platform', status: 'landed', targetDir: root });
  const [initial, imported] = rules(root);
  assert.equal(imported.id, 'from-platform');
  assert.equal(imported.status, 'landed');
  assert.deepEqual(imported.sourceIds, [pack.id]);
  pack = { ...pack, id: pack.id.replace('rule-', 'exp-'), name: '改名后', trace: {} };
  assert.equal((await send()).duplicate, true);
  assert.deepEqual(calls(), []);
  pack = { id: 'another', name: '改 #1 提交时阻断', summary: '调整已有规则', trace: { rule_id: 'other-id' } };
  await send();
  assert.deepEqual(calls(), ['plan', 'land']);
  assert.equal(rules(root).length, 2);
  assert.equal(rules(root)[0].id, initial.id);
  assert.deepEqual(rules(root)[0].sourceIds, ['another', 'other-id']);
  assert.equal((await send()).duplicate, true);
  assert.deepEqual(calls(), []);
});

test('设计新规则时只发规则摘要，详情按序号查', async () => {
  const { phasePrompt } = await import('../lib/task/task.js');
  const long = '约定'.repeat(200);
  const rules = [1, 2, 3].map((no) => ({
    id: 'r' + no, no, title: '规则 ' + no, content: long, exceptions: '保密的例外', decisions: '', scope: '.',
    enabled: true, stages: { code: 'error' }, status: 'landed', landed: null,
  }));
  const phase = { key: 'plan', kind: 'plan' };
  const tool = phasePrompt({ phase, index: 0, total: 1, rules, description: '新约定', submitMode: 'tool', lang: 'zh' });
  assert.match(tool, /现有规则（摘要/);
  assert.match(tool, /get_rule/);
  assert.doesNotMatch(tool, /保密的例外/, '摘要里不带例外等详情');
  assert.ok(!tool.includes(long), '摘要截断了约定内容');
  assert.match(tool, /约定…/);
  const file = phasePrompt({ phase, index: 0, total: 1, rules, description: '新约定', receiptPath: '/tmp/r.json', rulesFile: '/tmp/rules.json', lang: 'zh' });
  assert.match(file, /\/tmp\/rules\.json/);
});

test('业务代码变了不提示；基础文件变了先复核，只有影响检查方案才提示抹平差异', async (t) => {
  const { root, raw, call, calls } = setup(t);
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"1.0.0"}');
  call('init', '--ai', 'claude', '--yes', '--full-access');
  calls();
  // 有待处理事项时 check --json 退出码是 1，这里只读结果，不看退出码。
  const check = () => JSON.parse(raw('check', '--json').stdout);
  const state = () => check().archive.state;
  assert.equal(state(), 'fresh');

  // 改业务代码、写调试代码：不是基础文件，不会触发任何事。
  fs.mkdirSync(path.join(root, 'src'), { recursive: true });
  fs.writeFileSync(path.join(root, 'src/page.js'), 'console.log("debug")');
  assert.equal(state(), 'fresh');

  const { runTask } = await import('../lib/task/session.js');
  const previous = { path: process.env.PATH, home: process.env.AIPART_HOME };
  process.env.PATH = path.join(root, 'bin') + path.delimiter + previous.path;
  process.env.AIPART_HOME = path.join(root, '.home');
  t.after(() => {
    process.env.PATH = previous.path;
    if (previous.home === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = previous.home;
  });
  const review = () => runTask(root, { ai: 'claude', type: 'review', access: 'confirm' });

  // 改了基础文件但不影响检查：复核后记成新基准，不提示。
  fs.writeFileSync(path.join(root, 'package.json'), '{"version":"1.0.1"}');
  assert.equal(state(), 'review');
  assert.deepEqual(JSON.parse(call('check', '--json')).issues, []);
  assert.equal((await review()).verdict, 'same');
  assert.deepEqual(calls(), ['review']);
  assert.equal(state(), 'fresh');

  // 影响了检查：复核结论是 drift，出现抹平差异的提示；同一批改动不再复核。
  fs.writeFileSync(path.join(root, 'package.json'), '{"scripts":{"lint":"x"}}');
  assert.equal((await review()).verdict, 'drift');
  const issues = check().issues;
  assert.equal(state(), 'drift');
  assert.ok(issues.some((item) => /package\.json/.test(item) && /抹平差异/.test(item)));

  // 抹平差异：重新分析后档案按新内容保存，提示消失。
  calls();
  call('reconcile', '--yes', '--full-access');
  assert.deepEqual(calls(), ['analyze']);
  assert.equal(state(), 'fresh');
});
