import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { listenBridge, saveBridgeBinding } from '../lib/platform/bridge.js';
import { installed, linksFor, publicationId, remember } from '../lib/platform/rule-versions.js';
import { writeJson } from '../lib/platform/files.js';
import { apply } from '../lib/project/files.js';
import { init } from '../lib/project/project.js';
import { rules, saveRule } from '../lib/project/rules.js';
import { fakeClaude } from './fixtures/fake-claude.js';

// ui/index.js 在加载时记录终端类型。模拟交互环境，不启动真实终端或监听系统端口。
const tty = [process.stdin.isTTY, process.stdout.isTTY];
process.stdin.isTTY = process.stdout.isTTY = true;
const { main } = await import('../lib/cli/main.js');
const { currentShell, useShell } = await import('../lib/ui/index.js');
[process.stdin.isTTY, process.stdout.isTTY] = tty;

const pid = process.pid === 41001 || process.pid === 41002 ? 42001 : 41001;

function setup(t, listeners = []) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-startup-'));
  const { AIPART_HOME, AIPART_PLAIN } = process.env;
  process.env.AIPART_HOME = root;
  process.env.AIPART_PLAIN = '1';
  t.after(() => {
    for (const [key, value] of Object.entries({ AIPART_HOME, AIPART_PLAIN })) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });
  t.mock.method(process, 'cwd', () => root);
  const events = [];
  const kill = t.mock.method(process, 'kill', (pid, signal) => events.push([pid, signal]));
  const inspect = t.mock.method(childProcess, 'execFileSync', () => listeners.shift() ?? '');
  const server = Object.assign(new EventEmitter(), {
    listen(port, host) {
      events.push([host, port]);
      this.port = port;
      this.listening = true;
      this.emit('listening');
    },
    address() { return { port: this.port }; },
    unref() { events.push('unref'); },
    close() { this.listening = false; events.push('close'); },
  });
  t.mock.method(http, 'createServer', (handler) => server.on('request', handler));
  const panels = [];
  useShell({
    clear() { panels.length = 0; },
    heading() {},
    panel(title, lines) { panels.push(title, ...lines); },
    choose(_, choices) {
      events.push('menu');
      if (choices.some(({ value }) => value === 'quit')) return 'quit';
      throw Object.assign(Error('cancel'), { name: 'ExitPromptError' });
    },
  });
  return { root, events, server, panels, inspect, kill };
}

function postPack(server, pack, target_dir) {
  const request = Object.assign(Readable.from([JSON.stringify({ pack, target_dir })]), {
    method: 'POST', url: '/v1/apply', headers: { origin: 'http://127.0.0.1:5173' },
  });
  return new Promise((resolve) => server.emit('request', request, {
    writeHead(status) { this.status = status; },
    end(text) { resolve({ httpStatus: this.status, ...JSON.parse(text) }); },
  }));
}

const instance = 'https://example.test';

function versionScenario(t, { pack, failed, rejectFirst } = {}) {
  const { root } = setup(t);
  const previous = process.env.PATH;
  process.env.PATH = fakeClaude(root, { failed, capture: true }) + path.delimiter + previous;
  t.after(() => { process.env.PATH = previous; });
  apply(root, init(root, 'claude', true));
  saveBridgeBinding({ platform_url: instance, api_token: 'device' });
  const posts = [], output = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/v1/me') return Response.json({
      user: { id: 'alice' }, current_org: { org_id: 'org' }, session: { kind: 'device', access_level: 'standard' },
    });
    if (pathname === '/api/v1/pack-versions') return Response.json({ versioning: 1, items: pack && new URL(url).searchParams.get('ids').split(',').includes(pack.id) ? [pack] : [] });
    if (pathname === `/api/v1/store/${pack?.id}`) return Response.json(pack);
    if (pathname === '/api/v1/solutions/publish') {
      const body = JSON.parse(options.body);
      posts.push(body);
      if (rejectFirst && posts.length === 1) return new Response(null, { status: 503 });
      const normPayload = {
        ...body.payload,
        solution_id: body.solution_id,
        slug: body.slug,
        version: body.version,
      };
      const digest = 'sha256:' + JSON.stringify(normPayload).length;
      pack = {
        id: body.solution_id,
        solution_id: body.solution_id,
        namespace: 'alice',
        slug: body.slug,
        address: `@alice/${body.slug}`,
        kind: 'rule',
        mine: true,
        version: body.version,
        visibility: body.visibility,
        payload_digest: digest,
        status: 'published',
      };
      return Response.json(pack);
    }
    return new Response(null, { status: 404 });
  });
  const run = async (...actions) => {
    Object.assign(currentShell(), {
      clear() {}, notify() {}, input: () => actions.shift(), confirm: () => actions.shift(),
      panel: (title, lines) => output.push(title, ...lines), progress: (_, task) => task(),
      choose(message, choices) {
        output.push(message, ...choices.map((item) => item.name));
        const next = actions.shift();
        if (!choices.some((item) => item.value === next)) throw Object.assign(Error(`Unexpected ${message}: ${next}\n${output.join(' ')}`), { name: 'ExitPromptError' });
        return next;
      },
    });
    await main(['--full-access']);
    assert.deepEqual(actions, []);
  };
  return { root, posts, output, run };
}

test('连接后新增与修改共用同一发布 ID，失败可重试；独立约定分配新 ID，可选择只在本地落地', async (t) => {
  const { root, posts, run, output } = versionScenario(t, { rejectFirst: true });
  await run('add', '禁止 eval', 'accept', 'quit');
  const [first] = rules(root);
  const links = () => linksFor(root, instance, first.id);
  assert.ok(links()[0].pending);
  assert.match(output.join(' '), /所有用户可见/);
  await run('view', first.id, 'retry', 'quit');
  assert.equal(links()[0].version, '1.0.0');
  await run('view', first.id, 'modify', '改 #1 禁止间接调用', 'update', 'accept', 'quit');
  assert.equal(rules(root).length, 1);
  assert.equal(rules(root)[0].id, first.id);
  assert.match(rules(root)[0].content, /间接调用/);
  assert.equal(links()[0].version, '1.0.1');
  assert.equal(posts[2].solution_id, posts[0].solution_id);
  assert.equal(posts[2].version, '1.0.1');
  assert.equal(posts[2].payload.constraints[0].constraint_id, first.id);
  await run('view', first.id, 'modify', '独立约定', 'accept', 'quit');
  assert.notEqual(posts[3].solution_id, posts[0].solution_id);
  assert.notEqual(rules(root)[1].id, first.id);
  await run('add', '仅本地', 'local', 'quit');
  assert.equal(rules(root).length, 3);
  assert.equal(posts.length, 4);
});

const upstream = {
  id: 'upstream', kind: 'rule', version: '1.0.2', mine: false, status: 'published', name: '新约定',
  guide_md: '最新内容', trace: { rule_id: 'local-id' }, changes: [{ diff: '+example()' }], files: [{ content: 'example()' }],
};

test('查看规则按数字比较版本，离线只读本机记录', async (t) => {
  const { root, output, run } = versionScenario(t, { pack: { ...upstream, version: '1.0.10' } });
  apply(root, [saveRule(root, { id: 'local-id', title: '原规则', content: '原正文', status: 'landed' })]);
  const [rule] = rules(root);
  remember(root, instance, rule, installed(rule, { ...upstream, version: '1.0.9' }));
  await run('view', rule.id, 'back', 'quit');
  assert.match(output.join('\n'), /原规则 · 规则 v1\.0\.9 → v1\.0\.10 可更新/);
  const requests = globalThis.fetch.mock.callCount();
  const actions = ['view', rule.id, 'back', 'quit'];
  currentShell().choose = (_, choices) => {
    assert.ok(!choices.some(({ value }) => value === 'upload' || value === 'update:upstream'));
    return actions.shift();
  };
  await main(['--offline']);
  assert.deepEqual(actions, []);
  assert.equal(globalThis.fetch.mock.callCount(), requests);
});

test('push rule 预览不联网，实际推送与控制台共用版本，不上传文件或录制', async (t) => {
  const { root, posts, run } = versionScenario(t);
  t.mock.method(console, 'log', () => {});
  apply(root, [saveRule(root, { id: 'local-id', title: '原规则', content: '正文', status: 'landed' })]);
  const preview = await main(['push', 'rule', '1', '--dry-run']);
  assert.equal(globalThis.fetch.mock.callCount(), 0);
  assert.deepEqual(preview.payload.scaffolds, []);
  const item = await main(['push', 'rule', '1']);
  assert.equal(item.version, '1.0.0');
  assert.equal(posts[0].payload.constraints[0].constraint_id, 'local-id');
  await run('view', 'local-id', 'upload', 'private', true, 'quit');
  assert.equal(posts[1].solution_id, item.solution_id);
  assert.equal(posts[1].version, item.version);
});

for (const outcome of ['接受', '取消', '失败']) test(`本机模型合并平台新版：${outcome}，不反向发布`, async (t) => {
  const { root, posts, run, output } = versionScenario(t, { pack: upstream, failed: outcome === '失败' });
  apply(root, [saveRule(root, { id: 'local-id', title: '原规则', content: '本地定制', enabled: false, status: 'landed' })]);
  const [rule] = rules(root);
  remember(root, instance, rule, installed({ ...rule, content: '原始正文' }, { ...upstream, version: '1.0.0' }));
  await run('view', rule.id, 'update:upstream', true, outcome === '取消' ? 'cancel' : 'accept', 'quit');
  assert.match(output.join(' '), /双方有修改/);
  const prompts = fs.readFileSync(path.join(root, 'prompts.log'), 'utf8');
  assert.match(prompts, /本地定制/);
  assert.match(prompts, /最新内容/);
  assert.match(prompts, /\+example\(\)/);
  const [link] = linksFor(root, instance, rule.id);
  assert.equal(link.version, outcome === '接受' ? '1.0.2' : '1.0.0');
  if (outcome === '接受') {
    assert.equal(link.merged, true);
    assert.deepEqual(rules(root).map((entry) => [entry.id, entry.enabled]), [[rule.id, false]]);
  } else assert.deepEqual(rules(root), [rule]);
  assert.deepEqual(posts, []);
  assert.equal(fs.existsSync(path.join(root, '.aipart-packs')), false);
});

test('另一台机器导入自己发布的规则后，修改更新原条目', async (t) => {
  const id = publicationId({ user: 'alice', org: 'org' }, upstream.trace.rule_id, 'rule');
  const pack = { ...upstream, id, mine: true, version: '1.0.0' };
  const { root, posts, run } = versionScenario(t, { pack });
  apply(root, [saveRule(root, { id: pack.trace.rule_id, title: '原规则', content: '正文', status: 'landed' })]);
  const [rule] = rules(root);
  remember(root, instance, rule, installed(rule, pack));
  await run('view', rule.id, 'modify', '改 #1 新约定', 'update', 'accept', 'quit');
  assert.equal(posts.length, 1);
  assert.equal(posts[0].solution_id, pack.id);
  assert.equal(posts[0].version, '1.0.1');
  assert.equal(posts[0].payload.constraints[0].constraint_id, pack.trace.rule_id);
  assert.deepEqual(linksFor(root, instance, rule.id).map((link) => [link.id, link.version]), [[pack.id, '1.0.1']]);
});

test('修改其他作者的规则发布为自己的派生条目，保留上游关联', async (t) => {
  const { root, posts, run } = versionScenario(t, { pack: upstream });
  apply(root, [saveRule(root, { id: 'local-id', title: '原规则', content: '正文', status: 'landed' })]);
  const [rule] = rules(root);
  remember(root, instance, rule, installed(rule, upstream));
  await run('view', rule.id, 'modify', '改 #1 新约定', 'update', 'accept', 'quit');
  assert.notEqual(posts[0].solution_id, upstream.id);
  assert.notEqual(posts[0].payload.constraints[0].constraint_id, rule.id);
  assert.equal(posts[0].payload.derived_from.solution_id, upstream.id);
  assert.equal(posts[0].payload.derived_from.version, upstream.version);
  assert.equal(linksFor(root, instance, rule.id).length, 2);
});

test('网页发送规则：已存在时不打断菜单，新规则等待本机确认，取消不写入', async (t) => {
  const { root, server, panels } = setup(t);
  apply(root, init(root, 'claude', true));
  apply(root, [saveRule(root, { id: 'original', title: '已有规则', content: '内容' })]);
  const pack = { id: 'new-pack', name: '新规则', summary: '正文', trace: { rule_id: 'new-id' } };
  let resume, confirmed = false;
  const shell = currentShell();
  shell.refreshableChoose = () => confirmed ? 'quit' : new Promise((_, reject) => {
    resume = reject;
  });
  shell.refresh = () => {
    if (!resume) return false;
    resume(Object.assign(Error(), { name: 'RefreshPrompt' }));
    resume = null;
    return true;
  };
  let cancel;
  shell.confirm = () => new Promise((resolve) => {
    confirmed = true;
    cancel = () => resolve(false);
  });
  const running = main([]);
  await new Promise((resolve) => setImmediate(resolve));
  const duplicate = await postPack(server, { ...pack, trace: { rule_id: 'original' } });
  assert.equal(duplicate.httpStatus, 200);
  assert.equal(duplicate.status, 'pending');
  assert.equal(duplicate.duplicate, true);
  assert.equal(confirmed, false);
  assert.equal((await postPack(server, pack, path.dirname(root))).httpStatus, 400);
  const queued = await postPack(server, pack);
  assert.equal(queued.httpStatus, 202);
  assert.equal(queued.queued, true);
  assert.match(panels.join(' '), /new-id.*新规则.*正文/);
  assert.equal((await postPack(server, pack)).httpStatus, 400);
  cancel();
  await running;
  assert.deepEqual(rules(root).map((rule) => rule.id), ['original']);
  assert.equal(fs.existsSync(path.join(root, '.aipart-packs')), false);
});

test('网页发送新规则，终端确认后走 AI 设计和落地，保存平台规则 ID', async (t) => {
  const { root, server, panels } = setup(t);
  const previous = process.env.PATH;
  process.env.PATH = fakeClaude(root) + path.delimiter + previous;
  t.after(() => { process.env.PATH = previous; });
  apply(root, init(root, 'claude', true));
  saveBridgeBinding({ platform_url: instance });
  const pack = { id: 'pack-id', kind: 'rule', version: '1.0.3', name: '禁止使用 eval', summary: '禁止执行字符串代码', trace: { rule_id: 'stable-id' } };
  const shell = currentShell();
  let resume, response;
  shell.refreshableChoose = () => {
    if (response) return 'quit';
    response = postPack(server, pack);
    return new Promise((_, reject) => { resume = reject; });
  };
  shell.refresh = () => {
    resume(Object.assign(Error(), { name: 'RefreshPrompt' }));
    return true;
  };
  shell.notify = () => {};
  shell.confirm = () => {
    assert.deepEqual(rules(root), []);
    assert.match(panels.join(' '), /禁止使用 eval.*禁止执行字符串代码/);
    return true;
  };
  shell.choose = (_, choices) => choices.some((item) => item.value === 'accept') ? 'accept' : 'cancel';
  await main(['--full-access']);
  assert.equal((await response).httpStatus, 202);
  assert.deepEqual(rules(root).map(({ id, status }) => [id, status]), [['stable-id', 'landed']], panels.join(' '));
  assert.deepEqual(linksFor(root, instance, 'stable-id'), [installed(rules(root)[0], pack)]);
  assert.equal(fs.readFileSync(path.join(root, 'calls.log'), 'utf8'), 'analyze\nplan\nland\n');
});

test('无参数启动在初始化提示前监听，取消时释放端口', async (t) => {
  const { events } = setup(t);
  await assert.rejects(main([]), { name: 'ExitPromptError' });
  assert.deepEqual(events, [['127.0.0.1', 47821], 'unref', 'menu', 'close']);
});

test('控制台清理全部旧监听者，只强制结束仍占用默认端口的进程', async (t) => {
  const pids = `0\n1\n${process.pid}\n${pid}\n${pid + 1}\n${pid}\ninvalid`;
  const { root, events, inspect } = setup(t, [pids, pids, `${pid + 1}\n${pid + 2}`]);
  apply(root, init(root, 'claude', true));
  await main([]);
  if (process.platform !== 'win32') {
    assert.deepEqual(inspect.mock.calls[0].arguments.slice(0, 2),
      ['lsof', ['-nP', '-iTCP:47821', '-sTCP:LISTEN', '-t']]);
  }
  assert.deepEqual(events, [
    [pid, 'SIGTERM'], [pid + 1, 'SIGTERM'], [pid + 1, 'SIGKILL'],
    ['127.0.0.1', 47821], 'unref', 'menu', 'close',
  ]);
});

test('旧桥接先交接端口，退出时不再关闭已交接的监听', async (t) => {
  const { server, events, root } = setup(t);
  apply(root, init(root, 'claude', true));
  writeJson('bridge-47821.json', { key: 'previous' });
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    events.push([url, options.headers['X-Aipart-Release']]);
    return new Response(null, { status: 204 });
  });
  server.unref = () => server.close();
  await main([]);
  assert.deepEqual(events, [
    ['http://127.0.0.1:47821/_aipart/release', 'previous'],
    ['127.0.0.1', 47821], 'close', 'menu',
  ]);
});

test('其他终端已接管默认端口时，不再强制终止监听进程', async (t) => {
  const { server, kill } = setup(t, Array(3).fill(String(pid)));
  kill.mock.mockImplementation(() => writeJson('bridge-47821.json', { key: 'new-owner' }));
  server.listen = () => server.emit('error', Object.assign(Error('busy'), { code: 'EADDRINUSE' }));
  await assert.rejects(listenBridge(), { code: 'EADDRINUSE' });
  assert.deepEqual(kill.mock.calls.map((call) => call.arguments), [[pid, 'SIGTERM']]);
});

test('无法终止监听进程时保留控制台并显示错误', async (t) => {
  const { root, events, panels, kill } = setup(t, [String(pid), String(pid)]);
  apply(root, init(root, 'claude', true));
  kill.mock.mockImplementation(() => { throw Object.assign(Error('denied'), { code: 'EPERM' }); });
  await main([]);
  assert.deepEqual(events, ['menu']);
  assert.match(panels.join(' '), new RegExp(`47821.*${pid}.*denied`));
});

test('自定义端口不终止其他应用', async (t) => {
  const { server, events } = setup(t, ['41001', '123 other-app']);
  server.listen = () => server.emit('error', Object.assign(Error('busy'), { code: 'EADDRINUSE' }));
  await assert.rejects(listenBridge({ port: 47822 }), { code: 'EADDRINUSE' });
  assert.deepEqual(events, []);
});

test('脚本和离线选项不触发端口清理', async (t) => {
  const { inspect, events, root } = setup(t);
  const exitCode = process.exitCode;
  t.after(() => { process.exitCode = exitCode; });
  apply(root, init(root, 'claude', true));
  t.mock.method(console, 'log', () => {});
  for (const option of ['--offline', '--yes', '--json']) await main([option]);
  assert.equal(inspect.mock.callCount(), 0);
  assert.deepEqual(events, ['menu', 'menu']);
});
