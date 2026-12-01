import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const cli = fileURLToPath(new URL('../bin/aipart.js', import.meta.url));

function fakeClaude(root, { write = true } = {}) {
  const bin = path.join(root, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(
    path.join(bin, 'claude'),
    [
      '#!/usr/bin/env node',
      'const fs=require("node:fs");',
      'const args=process.argv.slice(2);',
      'if(args[0]==="--version")process.exit(0);',
      'const prompt=args.at(-1);',
      ...(write
        ? [
            'const marker="完成后把回执写入：";',
            'const at=prompt.lastIndexOf(marker);',
            'if(at<0)process.exit(4);',
            'const file=prompt.slice(at+marker.length).trim();',
            'const m=prompt.match(/用户描述：(.*)/);',
            'const title=m?m[1].trim():"";',
            'const line2=prompt.split("\\n").find(l=>l.startsWith("当前规则："));',
            'const current=line2?JSON.parse(line2.slice("当前规则：".length)):[];',
            'const make=t=>({title:t,content:t,stages:{code:"warn"},landed:{summary:"测试",files:["AGENTS.md"],verify:"echo ok"},status:"landed"});',
            'let rules=[];',
            'if(!current.length)rules=[make(title||"初始规则")];',
            'else if(title)rules=[make(title)];',
            'else rules=current.filter(r=>r.status!=="landed").map(r=>({...r,status:"landed",enabled:true,stages:{code:"error"}}));',
            'fs.writeFileSync(file,JSON.stringify({rules,archive:{commit:"",files:[],summary:"测试项目"},files:["AGENTS.md"],unfinished:[]}));',
          ]
        : []),
    ].join('\n'),
    { mode: 0o755 },
  );
  return bin;
}

test('AI 写回执后保存规则和档案，后续任务带上已有规则', (t) => {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-session-')),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = fakeClaude(root);
  const options = {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: bin + path.delimiter + process.env.PATH,
      AIPART_HOME: path.join(root, '.home'),
    },
  };
  const call = (...args) => {
    const result = spawnSync(process.execPath, [cli, ...args], options);
    assert.equal(result.status, 0, result.stderr);
    return result.stdout;
  };
  call('init', '--ai', 'claude', '--yes');
  let state = JSON.parse(call('check', '--json'));
  assert.equal(state.rules.length, 1);
  assert.equal(state.rules[0].title, '初始规则');
  assert.equal(state.rules[0].status, 'landed');
  assert.ok(state.rules[0].landed.files.includes('AGENTS.md'));
  assert.equal(state.archive.state, 'fresh');
  assert.deepEqual(state.issues, []);
  assert.doesNotMatch(
    fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8'),
    /aipart:/,
  );

  call('ask', '禁止定义 event 方法', '--yes');
  state = JSON.parse(call('check', '--json'));
  assert.deepEqual(
    state.rules.map((rule) => rule.title).sort(),
    ['禁止定义 event 方法', '初始规则'].sort(),
  );
  assert.deepEqual(state.issues, []);

  const id = state.rules.find((rule) => rule.title === '初始规则').id;
  call('disable', id);
  const pending = spawnSync(process.execPath, [cli, 'check', '--json'], options);
  assert.equal(pending.status, 1);
  state = JSON.parse(pending.stdout);
  assert.equal(state.rules.find((rule) => rule.id === id).status, 'pending');
  assert.ok(state.issues.includes('待落地：初始规则'));

  call('sync', '--yes');
  state = JSON.parse(call('check', '--json'));
  const synced = state.rules.find((rule) => rule.id === id);
  assert.equal(synced.status, 'landed');
  assert.equal(synced.enabled, false);
  assert.deepEqual(synced.stages, { code: 'warn' });
  assert.deepEqual(state.issues, []);

  call('enable', id, 'commit', 'error');
  state = JSON.parse(
    spawnSync(process.execPath, [cli, 'check', '--json'], options).stdout,
  );
  const raised = state.rules.find((rule) => rule.id === id);
  assert.deepEqual(raised.stages, { code: 'warn', commit: 'error' });
  assert.equal(raised.status, 'pending');
});

test('AI 没有写回执时保留骨架并提示重试', (t) => {
  const root = fs.realpathSync(
    fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-session-fail-')),
  );
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = fakeClaude(root, { write: false });
  const options = {
    cwd: root,
    encoding: 'utf8',
    env: {
      ...process.env,
      PATH: bin + path.delimiter + process.env.PATH,
      AIPART_HOME: path.join(root, '.home'),
    },
  };
  const result = spawnSync(
    process.execPath,
    [cli, 'init', '--ai', 'claude', '--yes'],
    options,
  );
  assert.equal(result.status, 1);
  assert.match(result.stderr, /没有写回执/);
  assert.ok(fs.existsSync(path.join(root, 'AGENTS.md')));
  const state = JSON.parse(
    spawnSync(process.execPath, [cli, 'check', '--json'], options).stdout,
  );
  assert.equal(state.rules.length, 0);
});
