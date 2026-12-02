import { createElement as h } from 'react';
import { render, Box, Text, useApp, useInput } from 'ink';
import { StaticLogo, RunningLogo } from './index.js';

const args = process.argv.slice(2);
const mode = args[0] ?? 'both';
const widthAt = args.indexOf('--width');
const requestedWidth = widthAt < 0 ? 32 : Number(args[widthAt + 1]);
if (!['static', 'running', 'both'].includes(mode) || !Number.isFinite(requestedWidth)) {
  console.error('用法：node demo/terminal-logo/demo.js [static|running|both] [--width 32]');
  process.exit(1);
}
const width = Math.max(16, Math.min(96, requestedWidth, (process.stdout.columns ?? 80) - 2));
const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
const animate = mode !== 'static' && interactive && !args.includes('--no-motion');
const color = !('NO_COLOR' in process.env) && process.env.FORCE_COLOR !== '0'
  && (Boolean(process.stdout.isTTY) || Boolean(process.env.FORCE_COLOR));

function ExitKey() {
  const { exit } = useApp();
  useInput((input, key) => { if (input === 'q' || key.escape) exit(); });
  return null;
}

function Demo() {
  const both = mode === 'both';
  const horizontal = both && (process.stdout.columns ?? 80) >= width * 2 + 6;
  const panel = (title, Component, props = {}) => h(Box, { flexDirection: 'column' },
    h(Text, { bold: true }, title), h(Component, { width, color, ...props }));
  return h(Box, { flexDirection: 'column' },
    h(Box, { flexDirection: horizontal ? 'row' : 'column', gap: 2 },
      mode !== 'running' && panel('1. 静态 Logo', StaticLogo),
      mode !== 'static' && panel('2. 运行中 · 开箱', RunningLogo, { reducedMotion: !animate })),
    animate && h(Text, { dimColor: true }, 'Q / Esc / Ctrl+C 退出'),
    animate && h(ExitKey));
}

const app = render(h(Demo));
const exited = app.waitUntilExit();
if (!animate) app.unmount();
await exited;
