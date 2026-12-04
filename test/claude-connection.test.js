import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import {
  configureClaude,
  claudeEnv,
  useLocalClaude,
} from '../lib/ai/claude-connection.js';
import { modelCatalog } from '../lib/ai/client.js';
import { apply } from '../lib/project/files.js';
import { init } from '../lib/project/project.js';
import { rules } from '../lib/project/rules.js';
import { runTask } from '../lib/task/session.js';
import { archiveEdits } from '../lib/project/archive.js';

test('官方 Key 使用 Anthropic 地址，并隔离继承的网关字段', async (t) => {
  const originalFetch = globalThis.fetch;
  const inherited = {
    ANTHROPIC_BASE_URL: 'https://old.example',
    ANTHROPIC_AUTH_TOKEN: 'old-token',
    CLAUDE_CODE_OAUTH_TOKEN: 'old-oauth',
    CLAUDE_CODE_USE_BEDROCK: '1',
    ANTHROPIC_CUSTOM_HEADERS: 'Authorization: Bearer old-token',
  };
  const previous = Object.fromEntries(
    Object.keys(inherited).map((key) => [key, process.env[key]]),
  );
  Object.assign(process.env, inherited);
  t.after(() => {
    useLocalClaude();
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  configureClaude({ key: 'official-fixture' });
  globalThis.fetch = async (url, options) => {
    assert.equal(url.href, 'https://api.anthropic.com/v1/models?limit=1000');
    assert.equal(options.headers['x-api-key'], 'official-fixture');
    assert.equal(options.headers.Authorization, undefined);
    assert.equal(options.redirect, 'error');
    return Response.json({
      data: [{ id: 'official-fixture-model', display_name: '当前官方模型' }],
    });
  };
  assert.equal(
    (await modelCatalog(process.cwd(), 'claude'))[0].id,
    'official-fixture-model',
  );
  const env = claudeEnv();
  assert.equal(env.ANTHROPIC_BASE_URL, 'https://api.anthropic.com');
  assert.equal(env.ANTHROPIC_API_KEY, 'official-fixture');
  for (const name of Object.keys(inherited).filter(
    (name) => name !== 'ANTHROPIC_BASE_URL',
  ))
    assert.equal(env[name], undefined);
  assert.equal(env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST, '1');
  assert.equal(process.env.ANTHROPIC_AUTH_TOKEN, 'old-token');
});

test('网关连接直接调用 Messages 接口，不启动本机 Claude Code', async (t) => {
  const cwd = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-claude-config-')),
  );
  const originalFetch = globalThis.fetch;
  const originalPath = process.env.PATH;
  const originalHome = process.env.AIPART_HOME;
  process.env.PATH = cwd + path.delimiter + originalPath;
  process.env.AIPART_HOME = path.join(cwd, 'local');
  t.after(() => {
    useLocalClaude();
    globalThis.fetch = originalFetch;
    process.env.PATH = originalPath;
    if (originalHome === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = originalHome;
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  fs.writeFileSync(path.join(cwd, 'claude'), '#!/bin/sh\nexit 9\n', {
    mode: 0o755,
  });
  fs.writeFileSync(path.join(cwd, 'package.json'), '{"name":"demo"}');
  const model = 'gateway-fixture-model';
  const receipt = {
    rules: [
      {
        title: '公共数据处理',
        content: '统一处理',
        stages: { code: 'warn' },
        landed: { summary: '已有检查', files: ['package.json'], verify: '' },
        status: 'landed',
      },
    ],
    archive: { files: ['package.json'], summary: '网关项目' },
    files: [],
    unfinished: [],
  };
  const bodies = [];
  globalThis.fetch = async (url, options) => {
    if (url.href.endsWith('/v1/models?limit=1000'))
      return Response.json({ data: [{ id: model }] });
    assert.equal(url.href, 'https://gateway.example/anthropic/v1/messages');
    assert.equal(options.headers.Authorization, 'Bearer gateway-fixture');
    assert.equal(options.headers['x-api-key'], undefined);
    const body = JSON.parse(options.body);
    bodies.push(body);
    const answered = body.messages.some(
      (message) =>
        message.role === 'user' &&
        message.content.some((block) => block.type === 'tool_result'),
    );
    const task = body.messages[0].content[0].text;
    const plan = task.startsWith('任务：设计新规则');
    return Response.json({
      content: answered
        ? [
            {
              type: 'tool_use',
              id: 'submit-1',
              name: 'submit',
              input: {
                receipt: plan
                  ? {
                      match: { type: 'new' },
                      rules: [
                        {
                          title: '公共数据处理',
                          content: '统一处理',
                          stages: { code: 'warn' },
                        },
                      ],
                    }
                  : receipt,
              },
            },
          ]
        : [
            { type: 'text', text: '先读配置' },
            {
              type: 'tool_use',
              id: 'read-1',
              name: 'read_file',
              input: { path: 'package.json' },
            },
          ],
    });
  };
  configureClaude({
    base: 'https://gateway.example/anthropic/v1/messages',
    key: 'gateway-fixture',
    header: 'bearer',
  });
  assert.equal((await modelCatalog(cwd, 'claude'))[0].id, model);
  apply(cwd, init(cwd, 'claude'));
  apply(
    cwd,
    archiveEdits(cwd, { files: ['package.json'], summary: '网关项目', checks: [] }),
  );
  const events = [];
  const result = await runTask(cwd, {
    ai: 'claude',
    model,
    type: 'rule',
    description: '统一处理',
    access: 'full',
    onEvent: (event) => events.push(event),
  });
  assert.deepEqual(
    result.phases.map((phase) => phase.kind),
    ['plan', 'land'],
  );
  assert.equal(rules(cwd)[0].content, '统一处理');
  assert.equal(rules(cwd)[0].status, 'landed');

  assert.equal(bodies.length, 4);
  assert.equal(bodies[0].model, model);
  assert.match(bodies[0].system, /aipart/);
  assert.match(bodies[0].system, /不要写进 package\.json/);
  assert.ok(bodies[0].tools.some((tool) => tool.name === 'write_file'));
  const replay = bodies[1].messages;
  assert.deepEqual(
    replay.map((message) => message.role),
    ['user', 'assistant', 'user'],
  );
  assert.equal(replay[2].content[0].tool_use_id, 'read-1');
  assert.match(replay[2].content[0].content, /demo/);
  assert.ok(events.some((event) => event.path === 'package.json'));
  assert.ok(
    !fs.readFileSync(path.join(cwd, '.aipart')).includes('gateway-fixture'),
  );
  const before = bodies.length;
  const cancelled = await runTask(cwd, {
    ai: 'claude',
    model,
    type: 'rule',
    description: '另一条',
    access: 'full',
    decide: async () => null,
  });
  assert.equal(cancelled.cancelled, true);
  assert.equal(bodies.length, before + 2);
  assert.equal(rules(cwd).length, 1);
});

test('本机 Claude Code 在后台运行，完整权限时跳过权限确认', async (t) => {
  const cwd = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-claude-cli-')),
  );
  const originalPath = process.env.PATH;
  const originalHome = process.env.AIPART_HOME;
  process.env.PATH = cwd + path.delimiter + originalPath;
  process.env.AIPART_HOME = path.join(cwd, 'local');
  t.after(() => {
    process.env.PATH = originalPath;
    if (originalHome === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = originalHome;
    fs.rmSync(cwd, { recursive: true, force: true });
  });
  useLocalClaude();
  const receipt = {
    rules: [
      {
        title: '禁用 event',
        content: '禁止定义 event 方法',
        stages: { code: 'error' },
        status: 'landed',
      },
    ],
    archive: { files: ['CLAUDE.md'], summary: '本机项目' },
  };
  fs.writeFileSync(
    path.join(cwd, 'claude'),
    [
      '#!/usr/bin/env node',
      'const fs=require("node:fs");',
      'const args=process.argv.slice(2);',
      'if(args[0]==="--version")process.exit(0);',
      'fs.writeFileSync(' + JSON.stringify(path.join(cwd, 'args.json')) + ',JSON.stringify(args));',
      'const say=e=>console.log(JSON.stringify(e));',
      'const full=args.includes("--dangerously-skip-permissions");',
      // 逐项确认时任务说明从标准输入来，改文件前要通过权限协议问 aipart。
      'const ask=args.includes("--permission-prompt-tool");',
      'const out=(prompt)=>prompt.includes("任务：分析项目")?{archive:{files:["CLAUDE.md"],summary:"本机项目"}}:prompt.includes("任务：设计新规则")?{match:{type:"new"},rules:[{title:"禁用 event",content:"禁止定义 event 方法",stages:{code:"error"}}]}:' +
        JSON.stringify(receipt) +
        ';',
      'function finish(prompt,allowed){',
      '  const marker="完成后把回执写入：";',
      '  const at=prompt.lastIndexOf(marker);',
      '  say({type:"assistant",message:{content:[{type:"tool_use",id:"t1",name:"Edit",input:{file_path:"src/a.js"}}]}});',
      '  if(at<0){say({type:"result",is_error:false,result:JSON.stringify(out(prompt)),permission_denials:[]});return;}',
      '  if(allowed)fs.writeFileSync(prompt.slice(at+marker.length).trim(),JSON.stringify(out(prompt)));',
      '  say({type:"result",is_error:false,result:"done",permission_denials:allowed?[]:[{tool_name:"Edit"}]});',
      '}',
      'if(!ask){finish(args.at(-1),full);process.exit(0);}',
      'let buf="",prompt="";',
      'process.stdin.on("data",d=>{buf+=d;let i;while((i=buf.indexOf("\\n"))>=0){const line=buf.slice(0,i);buf=buf.slice(i+1);if(!line.trim())continue;const e=JSON.parse(line);',
      '  if(e.type==="user"){prompt=e.message.content;say({type:"control_request",request_id:"p1",request:{subtype:"can_use_tool",tool_name:"Edit",input:{file_path:"src/a.js",old_string:"a",new_string:"b"}}});}',
      '  if(e.type==="control_response"&&e.response.request_id==="p1")finish(prompt,e.response.response.behavior==="allow");',
      '}});',
      'process.stdin.on("end",()=>process.exit(0));',
    ].join('\n'),
    { mode: 0o755 },
  );
  apply(cwd, init(cwd, 'claude'));
  // 逐项确认：Claude Code 要改文件时问 aipart，用户拒绝后这一步没完成。
  const asked = [];
  await assert.rejects(
    runTask(cwd, {
      ai: 'claude',
      type: 'rule',
      description: '禁用 event',
      access: 'confirm',
      confirm: async (action) => {
        asked.push(action);
        return false;
      },
    }),
    /没有权限使用 Edit/,
  );
  assert.deepEqual(asked.map((action) => [action.type, action.path]), [['write', 'src/a.js']]);
  let args = JSON.parse(fs.readFileSync(path.join(cwd, 'args.json'), 'utf8'));
  assert.ok(args.includes('-p'));
  assert.ok(args.includes('--permission-prompt-tool'));
  assert.deepEqual(args.slice(args.indexOf('--permission-mode'), args.indexOf('--permission-mode') + 2), [
    '--permission-mode',
    'default',
  ]);

  const events = [];
  const result = await runTask(cwd, {
    ai: 'claude',
    type: 'rule',
    description: '禁用 event',
    access: 'full',
    onEvent: (event) => events.push(event),
  });
  args = JSON.parse(fs.readFileSync(path.join(cwd, 'args.json'), 'utf8'));
  assert.ok(args.includes('--dangerously-skip-permissions'));
  assert.ok(!args.includes('--permission-mode'));
  assert.equal(result.receipt.rules[0].stages.code, 'error');
  assert.deepEqual(
    result.phases.map((phase) => phase.kind),
    ['plan', 'land'],
  );
  assert.deepEqual(
    events.find((event) => event.type === 'tool'),
    { type: 'tool', name: 'Edit', path: 'src/a.js' },
  );
});
