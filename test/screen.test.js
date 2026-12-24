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
  const raw = () => frame;
  const reset = () => (frame = '');
  return { stdout, stdin, press, text, raw, reset };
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
  shell.notify('  ◇ 读取 src/index.js');
  await wait(200);
  // 读文件只在底部一闪而过，不进时间线。
  let screen = term.text();
  assert.match(screen, /第 2\/3 步 · 补全文档/);
  assert.match(screen, /› 读取 package\.json/);
  await wait(1200);
  assert.match(term.text(), /› 读取 src\/index\.js/);
  await wait(1200);
  term.reset();
  shell.status('x');
  await wait();
  assert.doesNotMatch(term.text(), /› 读取/, '播完就消失，不循环');
  term.reset();
  shell.notify('  ◆ 写入 docs/DEVELOPMENT.md');
  shell.notify('  ✓ 改动 docs/DEVELOPMENT.md');
  await wait();
  screen = term.text();
  assert.match(screen, /\+\s+写入 docs\/DEVELOPMENT\.md/);
  assert.doesNotMatch(screen, /读取 package\.json/);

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

test('全屏界面：长预览上下翻页，回车默认取消', async (t) => {
  const term = fakeTerminal();
  term.stdout.columns = 60;
  const { createScreenShell } = await import('../lib/ui/screen.js');
  const shell = await createScreenShell({ noSplash: true, noAnimation: true, io: term });
  t.after(() => shell.close());
  await wait();
  shell.panel('发布预览', Array.from({ length: 24 }, (_, i) => `内容 ${i + 1}`));
  const answer = shell.confirm('发布？', { paged: true });
  await wait();
  assert.match(term.text(), /发布预览[\s\S]*1\/2/);
  term.reset();
  term.press('\x1b[B');
  await wait();
  assert.match(term.text(), /内容 24[\s\S]*2\/2/);
  term.reset();
  term.press('\x1b[A');
  await wait();
  assert.match(term.text(), /发布预览/);
  term.press('\r');
  assert.equal(await answer, false);
});

test('全屏界面：选项不加边框，名字放不下时折行完整显示，标志空闲时也显示', async (t) => {
  const term = fakeTerminal();
  term.stdout.columns = 60;
  const { createScreenShell } = await import('../lib/ui/screen.js');
  const shell = await createScreenShell({
    noSplash: true,
    noAnimation: true,
    io: { stdout: term.stdout, stdin: term.stdin },
  });
  t.after(() => shell.close());
  const long = '代码遵循 ESLint react-app 规则集，例外集中登记在 .eslintrc.js，不在业务代码里写 eslint-disable';
  const picked = shell.choose('选择规则', [
    { value: 'a', name: '●  ' + long, description: '范围 src' },
    { value: 'b', name: '●  禁止使用 eval' },
    { value: 'c', name: '返回' },
  ]);
  await wait();
  const text = term.text();
  const lines = text.slice(text.lastIndexOf('选择规则')).split('\n');
  assert.ok(!lines.some((line) => /[╭╮╰╯│]/.test(line)), '选项外不应有边框');
  assert.ok(!lines.some((line) => line.includes('…')), '选项名不应被截断');
  // 折行后拼回来是完整的名字。
  const joined = lines.join('').replace(/[\s❯]/g, '');
  assert.ok(joined.includes(long.replace(/\s/g, '')), '折行后应能拼回完整的名字');
  assert.ok(lines.some((line) => /❯ ●/.test(line)));
  assert.match(lines.join('\n'), /范围 src/);
  assert.ok(term.text().split('\n').some((line) => /[█▀▄]/.test(line)), '应显示标志');
  term.press('\x1b[B');
  await wait();
  term.press('\r');
  assert.equal(await picked, 'b');
});

test('全屏界面：内容超出一屏时，按一次 ↓ 光标就移到下一项', async (t) => {
  const term = fakeTerminal();
  term.stdout.columns = 80;
  term.stdout.rows = 30;
  const { createScreenShell } = await import('../lib/ui/screen.js');
  const shell = await createScreenShell({
    noSplash: true,
    noAnimation: true,
    io: { stdout: term.stdout, stdin: term.stdin },
  });
  t.after(() => shell.close());
  shell.heading('项目控制台');
  shell.phase({ index: 0, total: 1, label: '落实规则' });
  shell.notify("  ◆ 执行 cat > src/a.js <<'EOF'\nwindow.eval('1')\nEOF", 'command');
  const long =
    '代码阶段已生效并验证；提交与 CI 两个位置没接上：项目没有 git 仓库，也没有任何 CI 流水线（无 .github/、.gitlab-ci.yml），没有可挂载的位置。';
  for (let i = 0; i < 4; i++) shell.panel('落地失败', [long, long, long]);
  const picked = shell.choose('选择规则', [
    { value: 'a', name: '●  ESLint 例外集中登记' },
    { value: 'b', name: '●  禁止使用 eval', description: '范围 src' },
    { value: '', name: '返回' },
  ]);
  await wait();
  const frame = () => {
    const text = term.text();
    return text.slice(text.lastIndexOf('选择规则'));
  };
  assert.match(frame(), /❯ ● {2}ESLint/);
  term.reset();
  term.press('\x1b[B');
  await wait();
  assert.match(frame(), /❯ ● {2}禁止使用 eval/);
  // 整个画面不超过终端高度，否则终端会滚动，原地刷新就会错位。
  const lines = term.text().split('\n');
  const last = lines.lastIndexOf(lines.findLast((line) => /↑↓/.test(line)));
  const first = lines.findLastIndex((line, i) => i < last && /项目控制台/.test(line));
  assert.ok(last - first + 1 <= term.stdout.rows - 1, '画面高度超过终端');
  term.press('\r');
  assert.equal(await picked, 'b');
});

test('全屏界面：clear 清掉之前的记录，退出时清空画面并回到原来的屏幕', async (t) => {
  const term = fakeTerminal();
  const { createScreenShell } = await import('../lib/ui/screen.js');
  const shell = await createScreenShell({
    noSplash: true,
    noAnimation: true,
    io: { stdout: term.stdout, stdin: term.stdin },
  });
  let closed = false;
  t.after(() => closed || shell.close());
  shell.heading('项目控制台');
  shell.panel('需要处理', ['落地失败：旧规则']);
  await wait();
  assert.match(term.text(), /落地失败：旧规则/);
  shell.clear();
  shell.phase({ index: 0, total: 2, label: '设计新规则' });
  term.reset();
  await wait();
  assert.doesNotMatch(term.text(), /落地失败：旧规则/);
  assert.match(term.text(), /设计新规则/);
  term.reset();
  shell.close();
  closed = true;
  const raw = term.raw();
  assert.match(raw, /\x1b\[\?1049l/);
  const after = raw.slice(raw.lastIndexOf('\x1b[?1049l'));
  assert.doesNotMatch(after, /落地失败：旧规则|设计新规则/);
});

test('全屏界面：英文选项在空格处折行，不把单词拆开', async (t) => {
  const term = fakeTerminal();
  term.stdout.columns = 60;
  const { createScreenShell } = await import('../lib/ui/screen.js');
  const shell = await createScreenShell({
    noSplash: true,
    noAnimation: true,
    io: { stdout: term.stdout, stdin: term.stdin },
  });
  t.after(() => shell.close());
  shell.choose('Choose a rule', [
    { value: 'a', name: '●  Keep ESLint exceptions in one place, never silence them inline' },
    { value: '', name: 'Back' },
  ]);
  await wait();
  const text = term.text();
  const menu = text.slice(text.lastIndexOf('Choose a rule'));
  assert.match(menu, /never silence\s*\n\s+them inline/);
  assert.doesNotMatch(menu, /th\s*\n\s*em/);
});


test('全屏界面：带序号的列表输入 11 直接跳到第 11 条，回车选中', async (t) => {
  const term = fakeTerminal();
  const { createScreenShell } = await import('../lib/ui/screen.js');
  const shell = await createScreenShell({
    noSplash: true,
    noAnimation: true,
    io: { stdout: term.stdout, stdin: term.stdin },
  });
  t.after(() => shell.close());
  const choices = Array.from({ length: 12 }, (_, i) => ({
    value: 'r' + (i + 1),
    name: String(i + 1).padStart(2) + '  ●  规则 ' + (i + 1),
    no: i + 1,
  }));
  const picked = shell.numbered('选择规则', [...choices, { value: '', name: '返回' }]);
  await wait();
  assert.match(term.text(), /输入序号直接跳转/);
  term.press('1');
  await wait();
  term.press('1');
  await wait();
  assert.match(term.text(), /跳到 #11/);
  assert.match(term.text(), /❯ 11 {2}● {2}规则 11/);
  term.press('\r');
  assert.equal(await picked, 'r11');

  const again = shell.numbered('选择规则', choices);
  await wait();
  term.press('2');
  await wait();
  term.press('\r');
  assert.equal(await again, 'r2');
});

test('全屏界面：不用灰色，内联脚本命令显示成一句说明', async (t) => {
  const term = fakeTerminal();
  const prev = process.env.COLORTERM;
  process.env.COLORTERM = 'truecolor';
  process.env.FORCE_COLOR = '3';
  t.after(() => {
    if (prev === undefined) delete process.env.COLORTERM;
    else process.env.COLORTERM = prev;
    delete process.env.FORCE_COLOR;
  });
  const { createScreenShell } = await import('../lib/ui/screen.js?colors');
  const shell = await createScreenShell({ noSplash: true, noAnimation: true, io: { stdout: term.stdout, stdin: term.stdin } });
  t.after(() => shell.close());
  shell.heading('项目控制台', '说明');
  shell.phase({ index: 0, total: 2, label: '设计新规则' });
  shell.notify("  ◆ 执行 python3 - <<'PY'\nimport io\nPY", 'command');
  shell.notify("  ◆ 执行 cd src && node <<'JS'\nconsole.log(1)\nJS", 'command');
  shell.choose('下一步', [{ value: 'a', name: '查看规则', description: '约定和落地记录' }]);
  await wait(150);
  const raw = term.raw();
  for (const gray of ['140;129;117', '58;51;43', '38;5;245', '\x1b[2m', '\x1b[90m'])
    assert.ok(!raw.includes(gray), '出现了灰色：' + JSON.stringify(gray));
  const text = term.text();
  assert.match(text, /执行 运行 python3 脚本/);
  assert.match(text, /执行 cd src && 运行 node 脚本/);
  assert.doesNotMatch(text, /<<'PY'/);
});
