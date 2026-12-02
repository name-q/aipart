import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';

// Ink 检测到 CI 时只在卸载时输出最后一帧。这里模拟的是交互终端，
// 需要在加载 Ink 之前关掉它的 CI 判断。
process.env.CI = '0';

function fakeTerminal() {
  const stdout = new EventEmitter();
  stdout.columns = 90;
  stdout.rows = 26;
  stdout.isTTY = true;
  let frame = '';
  stdout.write = (chunk) => {
    frame += String(chunk);
    return true;
  };
  const stdin = new EventEmitter();
  stdin.isTTY = true;
  stdin.setRawMode = () => {};
  stdin.setEncoding = () => {};
  stdin.resume = () => {};
  stdin.pause = () => {};
  stdin.ref = () => {};
  stdin.unref = () => {};
  stdin.read = () => null;
  const press = (text) => {
    stdin.read = (() => {
      let sent = false;
      return () => (sent ? null : ((sent = true), text));
    })();
    stdin.emit('readable');
    stdin.emit('data', text);
  };
  const text = () => frame.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  const reset = () => (frame = '');
  return { stdout, stdin, press, text, reset };
}

const wait = (ms = 60) => new Promise((resolve) => setTimeout(resolve, ms));

test('全屏界面：菜单按键选择、时间线、步骤和中断', async (t) => {
  const term = fakeTerminal();
  const { createScreenShell } = await import('../lib/ui/screen.js');
  const shell = await createScreenShell({
    project: 'demo',
    branch: '147',
    noSplash: true,
    noAnimation: true,
    io: { stdout: term.stdout, stdin: term.stdin },
  });
  t.after(() => shell.close());
  await wait();
  shell.heading('项目控制台');
  shell.status('Claude Code · 完整权限');
  await wait();
  assert.match(term.text(), /aipart/);
  assert.match(term.text(), /demo · 147/);
  assert.match(term.text(), /Claude Code · 完整权限/);

  const picked = shell.choose('下一步', [
    { value: 'view', name: '查看规则' },
    { value: 'add', name: '新增规则', description: '交给 AI' },
  ]);
  await wait();
  assert.match(term.text(), /❯ 查看规则/);
  term.press('\x1b[B');
  await wait();
  term.press('\r');
  assert.equal(await picked, 'add');

  term.reset();
  shell.phase({ index: 1, total: 3, label: '补全文档' });
  shell.notify('  ◇ 读取 package.json');
  shell.notify('  ◆ 写入 docs/DEVELOPMENT.md');
  shell.notify('  ✓ 改动 docs/DEVELOPMENT.md');
  await wait();
  const screen = term.text();
  assert.match(screen, /第 2\/3 步 · 补全文档/);
  assert.match(screen, /·\s+读取 package\.json/);
  assert.match(screen, /\+\s+写入 docs\/DEVELOPMENT\.md/);

  const answer = shell.input('你的回答', { optional: true });
  await wait();
  term.press('\x03');
  await assert.rejects(answer, { name: 'ExitPromptError' });

  const level = shell.choose('级别', [
    { value: 'warn', name: '提醒' },
    { value: 'error', name: '阻断' },
  ]);
  await wait();
  term.press('\x1b');
  await assert.rejects(level, { name: 'AbortPromptError' });
});
