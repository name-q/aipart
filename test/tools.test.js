import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

import { apiTurn } from '../lib/ai/api-client.js';
import { executeTool, runToolTask } from '../lib/task/tools.js';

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

  fs.writeFileSync(path.join(root, 'monkey.ts'), 'export {}');
  fs.writeFileSync(path.join(root, 'id_rsa'), 'private');
  assert.equal((await run('read_file', { path: 'monkey.ts' })).content, 'export {}');
  assert.match((await run('read_file', { path: 'id_rsa' })).content, /凭据/);
  assert.match(
    (await run('write_file', { path: '.env.local', content: 'x' }, () => true))
      .content,
    /凭据/,
  );
  assert.equal(fs.existsSync(path.join(root, '.env.local')), false);
});

test('执行命令时去掉 AI 凭据环境变量', async (t) => {
  const root = fixture(t);
  const keys = ['OPENAI_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'NPM_TOKEN'];
  const previous = Object.fromEntries(keys.map((key) => [key, process.env[key]]));
  for (const key of keys) process.env[key] = 'leak-' + key;
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  const result = await executeTool({
    root,
    call: call('run_command', { command: 'env' }),
    confirm: () => true,
  });
  assert.match(result.content, /退出码 0/);
  assert.doesNotMatch(result.content, /leak-/);
  assert.match(result.content, /PATH=/);
});

test('模型没有调用工具时提醒继续，仍未提交就结束', async (t) => {
  const root = fixture(t);
  const seen = [];
  let round = 0;
  const result = await runToolTask({
    root,
    name: 'deepseek',
    model: 'm',
    turns: [{ role: 'user', content: '任务' }],
    ask: async ({ turns }) => {
      seen.push(turns.at(-1));
      round++;
      if (round === 2)
        return {
          text: '',
          calls: [call('submit', { receipt: { rules: [] } })],
        };
      return { text: '我完成了', calls: [] };
    },
  });
  assert.deepEqual(result.receipt, { rules: [] });
  assert.match(seen[1].content, /submit/);

  const never = await runToolTask({
    root,
    name: 'deepseek',
    model: 'm',
    turns: [{ role: 'user', content: '任务' }],
    ask: async () => ({ text: '好的', calls: [] }),
  });
  assert.equal(never.receipt, null);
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

test('OpenAI Responses 格式回放工具调用，ChatGPT 登录走流式响应', async (t) => {
  const root = fixture(t);
  fs.writeFileSync(path.join(root, 'a.txt'), 'hello');
  const { useApiKey, useChatGPT, clearApiCredential } = await import(
    '../lib/ai/api-client.js'
  );
  const nativeFetch = globalThis.fetch;
  t.after(() => {
    globalThis.fetch = nativeFetch;
    clearApiCredential('openai');
  });
  const bodies = [];
  const reply = (body) => {
    const hasOutput = body.input.some(
      (item) => item.type === 'function_call_output',
    );
    return hasOutput
      ? [
          {
            type: 'function_call',
            call_id: 'c2',
            name: 'submit',
            arguments: JSON.stringify({ receipt: { rules: [] } }),
          },
        ]
      : [
          {
            type: 'function_call',
            call_id: 'c1',
            name: 'read_file',
            arguments: '{"path":"a.txt"}',
          },
        ];
  };
  globalThis.fetch = async (url, options) => {
    const body = JSON.parse(options.body);
    bodies.push(body);
    const output = reply(body);
    if (body.stream)
      return new Response(
        'data: ' +
          JSON.stringify({ type: 'response.completed', response: { output } }) +
          '\n\n',
        { headers: { 'Content-Type': 'text/event-stream' } },
      );
    return Response.json({ output });
  };
  const run = () =>
    runToolTask({
      root,
      name: 'openai',
      model: 'm',
      turns: [{ role: 'user', content: '任务' }],
      ask: (args) => apiTurn(args.name, args.model, args.turns, args.tools),
    });

  useApiKey('openai', 'fixture-key', 'https://api.example/v1');
  assert.deepEqual((await run()).receipt, { rules: [] });
  const second = bodies[1].input;
  assert.deepEqual(
    second.filter((item) => item.type).map((item) => item.type),
    ['function_call', 'function_call_output'],
  );
  assert.equal(second.at(-1).call_id, 'c1');
  assert.equal(second.at(-1).output, 'hello');
  assert.equal(bodies[0].stream, undefined);
  assert.equal(bodies[0].store, false);

  bodies.length = 0;
  useChatGPT({ accessToken: 'oauth', expiresAt: Date.now() + 60000 });
  assert.deepEqual((await run()).receipt, { rules: [] });
  assert.equal(bodies.length, 2);
  assert.ok(bodies.every((body) => body.stream === true));
});

test('回执格式不对时退回给模型修正，级别写成字符串也能识别', async (t) => {
  const root = fixture(t);
  const { parseReceipt } = await import('../lib/task/task.js');
  const parsed = parseReceipt(root, {
    rules: [
      {
        title: 'a',
        content: 'a',
        stages: { code: 'warning', commit: 'false', ci: 'off' },
      },
    ],
  });
  assert.deepEqual(parsed.rules[0].stages, {
    code: 'warn',
    commit: false,
    ci: false,
  });
  assert.throws(
    () =>
      parseReceipt(root, {
        rules: [{ title: 'a', content: 'a', stages: { ci: 'sometimes' } }],
      }),
    /ci = "sometimes"/,
  );

  const seen = [];
  const events = [];
  let round = 0;
  const bad = { rules: [{ title: 'a', content: 'a', stages: { ci: 'x' } }] };
  const good = { rules: [{ title: 'a', content: 'a', stages: { ci: 'error' } }] };
  const result = await runToolTask({
    root,
    name: 'deepseek',
    model: 'm',
    turns: [{ role: 'user', content: '任务' }],
    validate: (value) => parseReceipt(root, value),
    onEvent: (event) => events.push(event),
    ask: async ({ turns }) => {
      seen.push(turns.at(-1));
      round++;
      return {
        text: '',
        calls: [call('submit', { receipt: round === 1 ? bad : good })],
      };
    },
  });
  assert.equal(round, 2);
  assert.match(seen[1].content, /没有通过校验.*ci/);
  assert.equal(result.parsed.rules[0].stages.ci, 'error');
  assert.ok(events.some((event) => event.type === 'retry'));

  await assert.rejects(
    runToolTask({
      root,
      name: 'deepseek',
      model: 'm',
      turns: [{ role: 'user', content: '任务' }],
      validate: (value) => parseReceipt(root, value),
      ask: async () => ({ text: '', calls: [call('submit', { receipt: bad })] }),
    }),
    /回执格式不正确/,
  );
});

test('提问时把可选答案交给界面，界面返回用户的选择', async (t) => {
  const root = fixture(t);
  const asked = [];
  const result = await executeTool({
    root,
    call: call('ask_user', {
      question: '要不要把 no-eval 提成 error？',
      context: '现在是 warn',
      options: [
        { label: '提成 error', description: '违规时编译失败' },
        '保持 warn',
        { label: '' },
      ],
    }),
    askUser: async (value) => {
      asked.push(value);
      return '提成 error';
    },
  });
  assert.deepEqual(asked, [
    {
      question: '要不要把 no-eval 提成 error？',
      context: '现在是 warn',
      options: [
        { label: '提成 error', description: '违规时编译失败' },
        { label: '保持 warn', description: '' },
      ],
    },
  ]);
  assert.equal(result.content, '用户回答：提成 error');
  const skipped = await executeTool({
    root,
    call: call('ask_user', { question: '?', options: ['a', 'b'] }),
    askUser: async () => '',
  });
  assert.match(skipped.content, /稳妥的做法/);
});

test('设计这一步只读，写文件会被拒绝', async (t) => {
  const root = fixture(t);
  const result = await executeTool({
    root,
    call: call('write_file', { path: 'a.txt', content: 'x' }),
    confirm: () => true,
    readOnly: true,
  });
  assert.match(result.content, /只读/);
  assert.equal(fs.existsSync(path.join(root, 'a.txt')), false);
});

test('任务说明要求独立配置文件，停用规则时从文档里删掉', async () => {
  const { phasePrompt, systemPrompt } = await import('../lib/task/task.js');
  assert.match(systemPrompt('zh'), /不要写进 package\.json/);
  const prompt = phasePrompt({
    phase: {
      kind: 'land',
      rule: { id: 'r1', title: '禁用 eval', content: '禁用 eval', enabled: false, stages: { code: 'error' } },
    },
    index: 0,
    total: 1,
  });
  assert.match(prompt, /整条删掉/);
  assert.doesNotMatch(prompt, /保留文档里的约定/);
});

test('get_rule 按序号返回规则详情，序号不存在时说明原因', async () => {
  const { executeTool, toolSpecs } = await import('../lib/task/tools.js');
  assert.ok(toolSpecs('zh', { withRules: true }).some((spec) => spec.name === 'get_rule'));
  assert.ok(!toolSpecs('zh').some((spec) => spec.name === 'get_rule'));
  const ruleDetails = [{ id: 'r2', title: '禁止 eval', exceptions: '无' }];
  const hit = await executeTool({ root: process.cwd(), call: { name: 'get_rule', args: { id: 'r2' } }, ruleDetails, lang: 'zh' });
  assert.equal(JSON.parse(hit.content).title, '禁止 eval');
  const miss = await executeTool({ root: process.cwd(), call: { name: 'get_rule', args: { id: 'r9' } }, ruleDetails, lang: 'en' });
  assert.match(miss.content, /No rule with id r9/);
});

test('模型给出无法解析的工具参数时退回重发，不中断任务', async () => {
  const { runToolTask } = await import('../lib/task/tools.js');
  const replies = [
    { calls: [{ id: 'a', name: 'read_file', args: { [Symbol.for('aipart.badArguments')]: true } }] },
    { calls: [{ id: 'b', name: 'submit', args: { receipt: { files: [] } } }] },
  ];
  const seen = [];
  const result = await runToolTask({
    root: process.cwd(),
    name: 'deepseek',
    turns: [{ role: 'user', content: '任务' }],
    ask: async ({ turns }) => {
      seen.push(turns.at(-1));
      return replies.shift();
    },
    validate: (receipt) => receipt,
    lang: 'zh',
  });
  assert.deepEqual(result.receipt, { files: [] });
  assert.match(seen[1].content, /不是合法的 JSON/);
});
