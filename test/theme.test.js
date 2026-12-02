import test from 'node:test';
import assert from 'node:assert/strict';
import { colorLevel, createTheme, petals } from '../lib/ui/theme.js';
import { mark } from '../lib/assets/mark.js';
import { createPlainShell } from '../lib/ui/plain.js';

test('按终端能力选择颜色档位', () => {
  const tty = { isTTY: true };
  assert.equal(colorLevel({ COLORTERM: 'truecolor' }, tty), 3);
  assert.equal(colorLevel({ TERM: 'xterm-256color' }, tty), 2);
  assert.equal(colorLevel({ TERM: 'xterm' }, tty), 1);
  assert.equal(colorLevel({ NO_COLOR: '', COLORTERM: 'truecolor' }, tty), 0);
  assert.equal(colorLevel({ COLORTERM: 'truecolor' }, { isTTY: false }), 0);
});

test('无颜色时用文字表达级别，有颜色时字标按花瓣顺序着色', () => {
  const plain = createTheme(0);
  assert.equal(plain.wordmark(), 'aipart');
  assert.deepEqual(
    ['error', 'warn', false].map((level) => plain.chip(level)),
    ['[阻断]', '[提醒]', '[—]'],
  );
  const color = createTheme(2);
  assert.match(color.wordmark(), /38;5;223m a|38;5;223ma/);
  assert.match(color.wordmark(), /38;5;202mt/);
  assert.match(color.chip('error'), /48;5;202m 阻断 /);
  assert.equal(petals.length, 5);
});

test('像素标志是偶数行、等宽、只含五种颜色', () => {
  assert.equal(mark.length % 2, 0);
  assert.ok(mark.every((row) => row.length === mark[0].length));
  assert.ok(mark.every((row) => /^[.caode]+$/.test(row)));
  assert.ok(mark.some((row) => row.includes('e')));
});

test('非交互输出每行带 [aipart] 前缀，不含控制字符', () => {
  const lines = [];
  const shell = createPlainShell({
    interactive: false,
    write: (text) => lines.push(text),
  });
  shell.heading('项目设置', '选择工具');
  shell.panel('结果', ['一条规则']);
  shell.notify('  · 读取 package.json');
  assert.ok(lines.length >= 4);
  for (const line of lines) {
    assert.match(line, /^\[aipart\] /);
    assert.doesNotMatch(line, /\x1b/);
  }
});
