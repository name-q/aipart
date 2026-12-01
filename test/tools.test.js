import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { apiTurn } from '../lib/api-client.js';
import { executeTool, runToolTask } from '../lib/tools.js';

function fixture(t) {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-tools-')),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

const call = (name, args) => ({ id: name, name, args });

test('工具只能访问项目内的普通文件，写文件需要确认', async (t) => {
  const root = fixture(t);
  const outside = fixture(t);
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello');
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=1');
  fs.writeFileSync(path.join(root, '.eslintrc.js'), 'module.exports={};');
  fs.mkdirSync(path.join(root, '.git'));
  fs.writeFileSync(path.join(root, '.git/config'), 'x');
  fs.symlinkSync(outside, path.join(root, 'link'));
  const run = (name, args, confirm) =>
    executeTool({ root, call: call(name, args), confirm });

  const listed = await run('list_files', {});
  assert.match(listed.content, /a\.txt/);
  assert.match(listed.content, /\.eslintrc\.js/);
  assert.doesNotMatch(listed.content, /\.env|\.git|link/);
  assert.deepEqual((await run('read_file', { path: 'a.txt' })).content, 'hello');
  for (const [name, args, pattern] of [
    ['read_file', { path: '.env' }, /凭据/],
    ['read_file', { path: '.git/config' }, /\.git/],
    ['read_file', { path: '../x' }, /范围/],
    ['read_file', { path: 'link' }, /符号链接/],
    ['read_file', { path: 'missing.txt' }, /不存在/],
  ])
    assert.match((await run(name, args)).content, pattern);

  const refused = await run('write_file', {
    path: 'src/new.txt',
    content: 'new',
  });
  assert.match(refused.content, /拒绝/);
  assert.equal(fs.existsSync(path.join(root, 'src/new.txt')), false);
  const written = await run(
    'write_file',
    { path: 'src/new.txt', content: 'new' },
    () => true,
  );
  assert.match(written.content, /已写入/);
  assert.equal(fs.readFileSync(path.join(root, 'src/new.txt'), 'utf8'), 'new');

  const searched = await run('search', { query: 'hello' });
  assert.match(searched.content, /a\.txt:1: hello/);
  assert.doesNotMatch(searched.content, /SECRET/);

  const command = await run('run_command', { command: 'echo done' });
  assert.match(command.content, /拒绝/);
  const executed = await run(
    'run_command',
    { command: 'echo done' },
    () => true,
  );
  assert.match(executed.content, /done/);
});

test('API 模型通过工具读取、修改项目并提交回执', async (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello');
  const requests = [];
  const confirmed = [];
  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push(body);
    const toolMessages = body.messages.filter((m) => m.role === 'tool');
    const toolCalls =
      toolMessages.length === 0
        ? [
            call('list_files', {}),
            call('read_file', { path: 'a.txt' }),
          ]
        : toolMessages.length === 2
          ? [
              call('write_file', { path: 'src/app.txt', content: 'from ai' }),
              call('submit', {
                receipt: {
                  rules: [],
                  files: ['src/app.txt'],
                  archive: { stack: 'fixture' },
                },
              }),
            ]
          : [];
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({
        choices: [
          {
            message: {
              role: 'assistant',
              content: toolCalls.length ? null : '完成',
              tool_calls: toolCalls.length
                ? toolCalls.map((item) => ({
                    id: item.id,
                    type: 'function',
                    function: {
                      name: item.name,
                      arguments: JSON.stringify(item.args),
                    },
                  }))
                : undefined,
            },
          },
        ],
      }),
    );
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const previous = {
    key: process.env.DEEPSEEK_API_KEY,
    base: process.env.DEEPSEEK_BASE_URL,
  };
  process.env.DEEPSEEK_API_KEY = 'fixture-key';
  process.env.DEEPSEEK_BASE_URL =
    'http://127.0.0.1:' + server.address().port + '/v1';
  t.after(() => {
    if (previous.key === undefined) delete process.env.DEEPSEEK_API_KEY;
    else process.env.DEEPSEEK_API_KEY = previous.key;
    if (previous.base === undefined) delete process.env.DEEPSEEK_BASE_URL;
    else process.env.DEEPSEEK_BASE_URL = previous.base;
  });

  const events = [];
  const result = await runToolTask({
    root,
    name: 'deepseek',
    model: 'fixture-model',
    turns: [
      { role: 'system', content: '整理项目规则' },
      { role: 'user', content: '加一条规则' },
    ],
    ask: (args) => apiTurn(args.name, args.model, args.turns, args.tools),
    confirm: (action) => {
      confirmed.push(action);
      return true;
    },
    onEvent: (event) => events.push(event),
  });

  assert.equal(result.receipt.archive.stack, 'fixture');
  assert.equal(
    fs.readFileSync(path.join(root, 'src/app.txt'), 'utf8'),
    'from ai',
  );
  assert.deepEqual(
    confirmed.map((action) => action.type),
    ['write'],
  );
  assert.equal(requests.length, 2);
  assert.equal(requests[0].model, 'fixture-model');
  assert.ok(requests[0].tools.some((tool) => tool.function.name === 'search'));
  const second = requests[1].messages;
  assert.equal(second[0].role, 'system');
  assert.deepEqual(
    second.filter((m) => m.role === 'tool').map((m) => m.tool_call_id),
    ['list_files', 'read_file'],
  );
  assert.ok(events.some((event) => event.type === 'submit'));
});
