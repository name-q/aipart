// 全屏终端界面：固定页头、步骤行、主区域、状态栏，原地刷新。
// 接口与 plain.js 相同，业务代码不感知用的是哪一种。
import { createElement as h, useEffect, useState } from 'react';
import htm from 'htm';
import { createTheme, petals, brand } from './theme.js';
import { createLogoFrame, lidsAt } from './logo.js';
import { version } from '../version.js';

const html = htm.bind(h);
const hex = Object.fromEntries(
  Object.entries(brand).map(([name, spec]) => [name, spec.hex]),
);
const quadrants = [' ', '▘', '▝', '▀', '▖', '▌', '▞', '▛', '▗', '▚', '▐', '▜', '▄', '▙', '▟', '█'];
const logoWidth = { splash: 32, side: 24 };
const logoCycle = 2600;
// 开合程度量化成有限几档并缓存，动画时不重复计算像素。
const logoSteps = 24;
const logoCache = new Map();

function logoRows(width, left, right) {
  const key = width + ':' + left + ':' + right;
  let rows = logoCache.get(key);
  if (rows) return rows;
  const pixels = createLogoFrame({
    width,
    resolution: 2,
    leftOpenness: left / logoSteps,
    rightOpenness: right / logoSteps,
  });
  rows = [];
  // 每个字符画 2×2 个子格，只画前景色，背景跟随终端。
  for (let y = 0; y < pixels.length; y += 2) {
    const runs = [];
    for (let x = 0; x < pixels[y].length; x += 2) {
      const cells = [pixels[y][x], pixels[y][x + 1], pixels[y + 1]?.[x], pixels[y + 1]?.[x + 1]];
      const glyph = quadrants[cells.reduce((bits, cell, i) => bits | (cell ? 1 << i : 0), 0)];
      const filled = cells.filter(Boolean).map((hex) => hex.slice(1).match(/../g).map((v) => parseInt(v, 16)));
      const fg = filled.length
        ? '#' + [0, 1, 2].map((i) => Math.round(filled.reduce((sum, rgb) => sum + rgb[i], 0) / filled.length).toString(16).padStart(2, '0')).join('')
        : undefined;
      const last = runs.at(-1);
      if (last && last.fg === fg) last.text += glyph;
      else runs.push({ fg, text: glyph });
    }
    rows.push(runs);
  }
  logoCache.set(key, rows);
  return rows;
}
const semantic = {
  ok: '#7ccf8a',
  warn: '#f2c14e',
  err: '#ff7a6b',
  info: '#8fb8ff',
  dim: '#8c8175',
  line: '#3a332b',
};

function width(text) {
  let total = 0;
  for (const char of String(text)) {
    const code = char.codePointAt(0);
    total +=
      code >= 0x1100 &&
      (code <= 0x115f ||
        (code >= 0x2e80 && code <= 0xa4cf) ||
        (code >= 0xac00 && code <= 0xd7a3) ||
        (code >= 0xf900 && code <= 0xfaff) ||
        (code >= 0xfe30 && code <= 0xfe4f) ||
        (code >= 0xff00 && code <= 0xff60) ||
        (code >= 0xffe0 && code <= 0xffe6))
        ? 2
        : 1;
  }
  return total;
}

function truncate(text, max) {
  const value = String(text ?? '');
  if (width(value) <= max) return value;
  let out = '';
  for (const char of value) {
    if (width(out + char) > max - 1) break;
    out += char;
  }
  return out + '…';
}

const stripAnsi = (text) => String(text ?? '').replace(/\x1b\[[0-9;]*m/g, '');

export async function createScreenShell({
  project = '',
  branch = '',
  noSplash = false,
  noAnimation = false,
  io = {},
} = {}) {
  const ink = await import('ink');
  const { render, Box, Text, useInput, useStdout } = ink;
  const theme = createTheme();
  const color = theme.level >= 2;
  const c = (name) => (color ? (hex[name] ?? semantic[name]) : undefined);

  const state = {
    page: '',
    status: '',
    steps: null,
    log: [],
    timeline: [],
    prompt: null,
    splash: !noSplash,
    busy: null,
  };
  const listeners = new Set();
  const update = (patch) => {
    Object.assign(state, typeof patch === 'function' ? patch(state) : patch);
    for (const listener of listeners) listener({ ...state });
  };
  const keep = 400;
  const pushLog = (entry) => update({ log: [...state.log, entry].slice(-keep) });
  const flushTimeline = () => {
    if (!state.timeline.length) return;
    update({ log: [...state.log, ...state.timeline].slice(-keep), timeline: [] });
  };

  function Wordmark() {
    if (!color) return html`<${Text} bold>aipart<//>`;
    return html`<${Text} bold>${[...'aipart'].map(
      (char, index) =>
        html`<${Text} key=${index} color=${hex[petals[Math.min(index, 4)]]}
          >${char}<//
        >`,
    )}<//>`;
  }

  function Logo({ size, running = false }) {
    const [elapsed, setElapsed] = useState(0);
    const moving = running && !noAnimation;
    useEffect(() => {
      if (!moving) return undefined;
      const start = Date.now();
      const timer = setInterval(() => setElapsed(Date.now() - start), 80);
      return () => clearInterval(timer);
    }, [moving]);
    const lids = moving ? lidsAt(elapsed, logoCycle) : { leftOpenness: 1, rightOpenness: 1 };
    const rows = logoRows(
      size,
      Math.round(lids.leftOpenness * logoSteps),
      Math.round(lids.rightOpenness * logoSteps),
    );
    return html`
      <${Box} flexDirection="column" flexShrink=${0}>
        ${rows.map(
          (runs, y) => html`<${Text} key=${y} wrap="truncate">${runs.map(
            (run, i) => html`<${Text} key=${i} color=${run.fg}>${run.text}<//>`,
          )}<//>`,
        )}
      <//>`;
  }

  function Splash({ columns }) {
    const showMark = color && columns >= 60;
    return html`
      <${Box} paddingX=${2} paddingY=${1} gap=${3} alignItems="center">
        ${showMark ? html`<${Logo} size=${logoWidth.splash} />` : null}
        <${Box} flexDirection="column">
          <${Box} gap=${1}><${Wordmark} /><${Text} color=${c('dim')}>${version}<//><//>
          ${project ? html`<${Text}>${project}${branch ? html`<${Text} color=${c('dim')}> · ${branch}<//>` : ''}<//>` : null}
          <${Text} color=${c('dim')}>团队 AI 规则与检查<//>
          <${Box} marginTop=${1}><${Text} color=${c('dim')}>按任意键继续<//><//>
        <//>
      <//>`;
  }

  function Header({ columns }) {
    const right = [project, branch].filter(Boolean).join(' · ');
    return html`
      <${Box} justifyContent="space-between" paddingX=${1} borderStyle="single"
        borderTop=${false} borderLeft=${false} borderRight=${false}
        borderColor=${c('line')}>
        <${Box} gap=${2}><${Wordmark} /><${Text} color=${c('dim')}>${state.page}<//><//>
        ${columns >= 60 ? html`<${Text} color=${c('dim')}>${truncate(right, columns - 30)}<//>` : null}
      <//>`;
  }

  function Steps({ steps, tick }) {
    const blocks = [];
    for (let i = 0; i < steps.total; i++) {
      const done = i < steps.index || (i === steps.index && steps.done);
      const now = i === steps.index && !steps.done;
      const fill = done
        ? c(petals[steps.total <= 1 ? 0 : Math.round((i / (steps.total - 1)) * 4)])
        : now
          ? c('orange')
          : c('line');
      const dim = now && !noAnimation && tick % 2;
      blocks.push(
        html`<${Text} key=${i} color=${fill} dimColor=${Boolean(dim)}
          >${color ? '▬▬▬' : done ? '■■■' : now ? '▶▶▶' : '···'}<//
        >`,
      );
    }
    return html`
      <${Box} paddingX=${1} gap=${1}>
        <${Box} gap=${0}>${blocks}<//>
        <${Text}>第 ${steps.index + 1}/${steps.total} 步 · ${steps.label}<//>
      <//>`;
  }

  function LogEntry({ entry, columns }) {
    if (entry.kind === 'panel')
      return html`
        <${Box} flexDirection="column" marginTop=${1}>
          <${Text} bold color=${entry.tone ? c(entry.tone) : undefined}>${entry.title}<//>
          ${entry.lines.map(
            (line, index) =>
              html`<${Text} key=${index} wrap="wrap">  ${stripAnsi(line)}<//>`,
          )}
        <//>`;
    if (entry.kind === 'phase')
      return html`
        <${Box} marginTop=${1}>
          <${Text} color=${entry.skipped ? c('ok') : c('orange')}>${entry.skipped ? '✓' : '▸'} <//>
          <${Text} bold>${entry.text}<//>
        <//>`;
    const glyph = { tool: '·', write: '+', command: '$', ask: '?', retry: '↺', done: '✓', text: ' ' }[entry.kind] ?? ' ';
    const tone = { tool: 'dim', write: 'amber', command: 'amber', ask: 'info', retry: 'warn', done: 'ok', text: 'dim' }[entry.kind];
    return html`
      <${Box}>
        <${Text} color=${c(tone)}>  ${glyph}  <//>
        <${Text} color=${entry.kind === 'tool' || entry.kind === 'text' ? c('dim') : undefined}
          >${truncate(stripAnsi(entry.text), Math.max(20, columns - 8))}<//
        >
      <//>`;
  }

  function Choose({ prompt, onDone }) {
    const items = prompt.choices;
    const start = Math.max(
      0,
      items.findIndex((item) => item.value === prompt.selected),
    );
    const [index, setIndex] = useState(start);
    const [query, setQuery] = useState('');
    const shown = prompt.searchable
      ? items.filter((item) =>
          [item.name, item.description ?? ''].some((text) =>
            String(text).toLowerCase().includes(query.toLowerCase()),
          ),
        )
      : items;
    const safe = Math.min(index, Math.max(0, shown.length - 1));
    useInput((input, key) => {
      if (key.upArrow || (!prompt.searchable && input === 'k'))
        setIndex((value) => (value - 1 + shown.length) % shown.length);
      else if (key.downArrow || (!prompt.searchable && input === 'j'))
        setIndex((value) => (value + 1) % shown.length);
      else if (key.return && shown[safe]) onDone(shown[safe].value);
      else if (key.escape) onDone(Symbol.for('aipart.cancel'));
      else if (prompt.searchable && key.backspace) setQuery((q) => q.slice(0, -1));
      else if (prompt.searchable && input && !key.ctrl && !key.meta) {
        setQuery((q) => q + input);
        setIndex(0);
      }
    });
    const visible = 12;
    const offset = Math.max(0, Math.min(safe - 4, shown.length - visible));
    const pad = Math.max(...shown.map((item) => width(item.name)), 0) + 2;
    return html`
      <${Box} flexDirection="column" borderStyle="round" borderColor=${c('orange')} paddingX=${1}>
        <${Text} color=${c('dim')}>${prompt.message}<//>
        ${prompt.searchable ? html`<${Text}>搜索：${query}<${Text} color=${c('orange')}>▏<//><//>` : null}
        ${shown.slice(offset, offset + visible).map((item, i) => {
          const at = offset + i === safe;
          return html`
            <${Box} key=${String(item.value) + i}>
              <${Text} color=${c('orange')}>${at ? '❯ ' : '  '}<//>
              <${Text} bold=${at}>${item.name}${' '.repeat(Math.max(1, pad - width(item.name)))}<//>
              ${item.description ? html`<${Text} color=${c('dim')}>${truncate(item.description, 60)}<//>` : null}
            <//>`;
        })}
        ${shown.length > visible ? html`<${Text} color=${c('dim')}>  共 ${shown.length} 项<//>` : null}
        ${!shown.length ? html`<${Text} color=${c('dim')}>  没有匹配的选项<//>` : null}
      <//>`;
  }

  function Pick({ prompt, onDone }) {
    const [index, setIndex] = useState(0);
    const [checked, setChecked] = useState(
      new Set(prompt.choices.filter((item) => item.checked).map((item) => item.value)),
    );
    const [error, setError] = useState('');
    useInput((input, key) => {
      const n = prompt.choices.length;
      if (key.upArrow || input === 'k') setIndex((v) => (v - 1 + n) % n);
      else if (key.downArrow || input === 'j') setIndex((v) => (v + 1) % n);
      else if (input === ' ') {
        const value = prompt.choices[index].value;
        const next = new Set(checked);
        if (next.has(value)) next.delete(value);
        else next.add(value);
        setChecked(next);
        setError('');
      } else if (key.return) {
        if (prompt.required && !checked.size) setError('至少选一项');
        else onDone(prompt.choices.filter((item) => checked.has(item.value)).map((item) => item.value));
      } else if (key.escape) onDone(Symbol.for('aipart.cancel'));
    });
    return html`
      <${Box} flexDirection="column" borderStyle="round" borderColor=${c('orange')} paddingX=${1}>
        <${Text} color=${c('dim')}>${prompt.message}<//>
        ${prompt.choices.map(
          (item, i) => html`
            <${Box} key=${String(item.value)}>
              <${Text} color=${c('orange')}>${i === index ? '❯ ' : '  '}<//>
              <${Text} color=${checked.has(item.value) ? c('ok') : c('dim')}>${checked.has(item.value) ? '◉ ' : '○ '}<//>
              <${Text} bold=${i === index}>${item.name}  <//>
              ${item.description ? html`<${Text} color=${c('dim')}>${item.description}<//>` : null}
            <//>`,
        )}
        ${error ? html`<${Text} color=${c('err')}>${error}<//>` : null}
      <//>`;
  }

  function Input({ prompt, onDone }) {
    const [value, setValue] = useState('');
    const [error, setError] = useState('');
    useInput((input, key) => {
      if (key.return) {
        if (!prompt.optional && !value.trim()) setError('请输入内容');
        else onDone(value);
      } else if (key.escape) onDone(Symbol.for('aipart.cancel'));
      else if (key.backspace || key.delete) setValue((v) => [...v].slice(0, -1).join(''));
      else if (input && !key.ctrl && !key.meta && !key.upArrow && !key.downArrow && !key.leftArrow && !key.rightArrow && !key.tab)
        setValue((v) => v + input);
    });
    const shown = prompt.secret ? '•'.repeat([...value].length) : value;
    return html`
      <${Box} flexDirection="column" borderStyle="round" borderColor=${c('orange')} paddingX=${1}>
        <${Text} color=${c('dim')}>${prompt.message}<//>
        <${Text}><${Text} color=${c('orange')}>› <//>${shown}<${Text} color=${c('orange')}>▏<//><//>
        ${error ? html`<${Text} color=${c('err')}>${error}<//>` : null}
      <//>`;
  }

  function Confirm({ prompt, onDone }) {
    const [yes, setYes] = useState(Boolean(prompt.initial));
    useInput((input, key) => {
      if (key.leftArrow || key.rightArrow || key.tab) setYes((v) => !v);
      else if (input === 'y') onDone(true);
      else if (input === 'n') onDone(false);
      else if (key.return) onDone(yes);
      else if (key.escape) onDone(false);
    });
    return html`
      <${Box} borderStyle="round" borderColor=${c('orange')} paddingX=${1} gap=${2}>
        <${Text}>${prompt.message}<//>
        <${Text} inverse=${yes} color=${yes ? c('orange') : undefined}> 是 <//>
        <${Text} inverse=${!yes} color=${!yes ? c('orange') : undefined}> 否 <//>
      <//>`;
  }

  function keysFor(prompt) {
    if (!prompt) return state.busy ? 'ctrl+c 中断' : '';
    if (prompt.type === 'choose')
      return prompt.searchable ? '输入搜索  ↑↓ 选择  ⏎ 确认  esc 返回' : '↑↓ 选择  ⏎ 确认  esc 返回';
    if (prompt.type === 'pick') return '↑↓ 移动  空格 勾选  ⏎ 确认';
    if (prompt.type === 'confirm') return '←→ 切换  y/n  ⏎ 确认';
    return '⏎ 确认  esc 返回';
  }

  function App() {
    const [view, setView] = useState({ ...state });
    const [tick, setTick] = useState(0);
    const { stdout } = useStdout();
    const [size, setSize] = useState({
      columns: stdout.columns || 80,
      rows: stdout.rows || 24,
    });
    useEffect(() => {
      listeners.add(setView);
      setView({ ...state });
      const resize = () => setSize({ columns: stdout.columns || 80, rows: stdout.rows || 24 });
      stdout.on('resize', resize);
      return () => {
        listeners.delete(setView);
        stdout.off('resize', resize);
      };
    }, []);
    useEffect(() => {
      if (noAnimation) return undefined;
      const timer = setInterval(() => setTick((t) => t + 1), 450);
      return () => clearInterval(timer);
    }, []);
    useInput((input, key) => {
      if (key.ctrl && input === 'c') {
        interrupt();
        return;
      }
      if (state.splash) update({ splash: false });
    });
    useEffect(() => {
      if (!view.splash) return undefined;
      const timer = setTimeout(() => update({ splash: false }), 800);
      return () => clearTimeout(timer);
    }, [view.splash]);

    const { columns, rows } = size;
    // 多步任务期间在时间线右侧放标志：AI 工作时开合，等你操作时停住。
    const sideLogo = color && view.steps && columns >= 100 && rows >= 24;
    const logColumns = sideLogo ? columns - logoWidth.side - 3 : columns;
    if (view.splash && rows >= 16)
      return html`<${Box} flexDirection="column" width=${columns}><${Splash} columns=${columns} /><//>`;

    const prompt = view.prompt;
    const done = (value) => {
      const resolve = prompt.resolve;
      update({ prompt: null });
      resolve(value);
    };
    const promptRows = !prompt
      ? 0
      : prompt.type === 'confirm'
        ? 3
        : prompt.type === 'input'
          ? 5
          : Math.min(12, prompt.choices.length) + 3 + (prompt.searchable ? 1 : 0) + (prompt.choices.length > 12 ? 1 : 0);
    const reserved = 4 + (view.steps ? 1 : 0) + (view.busy ? 1 : 0) + promptRows;
    const room = Math.max(4, rows - reserved);
    const entries = [...view.log, ...view.timeline];
    const visible = [];
    let used = 0;
    for (let i = entries.length - 1; i >= 0 && used < room; i--) {
      const entry = entries[i];
      const cost =
        entry.kind === 'panel' ? entry.lines.length + 2 : entry.kind === 'phase' ? 2 : 1;
      if (used + cost > room && visible.length) break;
      visible.unshift(entry);
      used += cost;
    }
    const spin = view.busy
      ? html`<${Box} paddingX=${1}><${Text} color=${c(petals[tick % 5])}>◆ <//><${Text} color=${c('dim')}>${view.busy}<//><//>`
      : null;
    return html`
      <${Box} flexDirection="column" width=${columns} height=${Math.max(8, rows - 1)}>
        <${Header} columns=${columns} />
        ${view.steps ? html`<${Steps} steps=${view.steps} tick=${tick} />` : null}
        <${Box} flexGrow=${1} paddingX=${1} overflow="hidden">
          <${Box} flexDirection="column" flexGrow=${1} overflow="hidden" justifyContent="flex-end">
            ${visible.map((entry, i) => html`<${LogEntry} key=${entries.length - visible.length + i} entry=${entry} columns=${logColumns} />`)}
          <//>
          ${sideLogo ? html`<${Box} paddingLeft=${2} paddingTop=${1}><${Logo} size=${logoWidth.side} running=${!prompt} /><//>` : null}
        <//>
        ${spin}
        ${prompt ? html`<${Box} paddingX=${1} flexDirection="column">
          ${prompt.type === 'choose' ? html`<${Choose} prompt=${prompt} onDone=${done} />` : null}
          ${prompt.type === 'pick' ? html`<${Pick} prompt=${prompt} onDone=${done} />` : null}
          ${prompt.type === 'input' ? html`<${Input} prompt=${prompt} onDone=${done} />` : null}
          ${prompt.type === 'confirm' ? html`<${Confirm} prompt=${prompt} onDone=${done} />` : null}
        <//>` : null}
        <${Box} justifyContent="space-between" paddingX=${1} borderStyle="single"
          borderBottom=${false} borderLeft=${false} borderRight=${false} borderColor=${c('line')}>
          <${Text} color=${c('dim')}>${truncate(view.status || view.hint || '', Math.max(10, columns - width(keysFor(prompt)) - 6))}<//>
          <${Text} color=${c('dim')}>${keysFor(prompt)}<//>
        <//>
      <//>`;
  }

  let instance = null;
  const mount = () => {
    instance = render(html`<${App} />`, {
      exitOnCtrlC: false,
      patchConsole: !io.stdout,
      ...(io.stdout ? { stdout: io.stdout, stdin: io.stdin } : {}),
    });
  };
  const unmount = () => {
    if (!instance) return;
    instance.unmount();
    instance = null;
  };
  const printTranscript = () => {
    const lines = [];
    for (const entry of state.log) {
      if (entry.kind === 'panel') {
        lines.push('', entry.title, ...entry.lines.map((line) => '  ' + stripAnsi(line)));
      } else if (entry.kind === 'phase') lines.push('', (entry.skipped ? '✓ ' : '▸ ') + entry.text);
      else lines.push('  ' + stripAnsi(entry.text));
    }
    if (lines.length) (io.stdout ?? process.stdout).write(lines.join('\n') + '\n');
  };

  let interrupts = 0;
  function interrupt() {
    interrupts += 1;
    if (state.prompt) {
      const { resolve } = state.prompt;
      update({ prompt: null });
      resolve(Symbol.for('aipart.interrupt'));
      return;
    }
    if (interrupts >= 2) {
      flushTimeline();
      unmount();
      printTranscript();
      process.stdout.write('已中断。已完成的步骤保留，重新运行同样的任务会从没完成的那一步继续。\n');
      process.exit(130);
    }
    pushLog({
      kind: 'panel',
      title: '正在等待 AI',
      lines: ['再按一次 ctrl+c 立即退出。已完成的步骤会保留。'],
      tone: 'warn',
    });
  }

  const ask = (prompt) =>
    new Promise((resolve, reject) => {
      update({
        prompt: {
          ...prompt,
          resolve: (value) => {
            if (value === Symbol.for('aipart.interrupt'))
              reject(Object.assign(Error('已取消'), { name: 'ExitPromptError' }));
            else if (value === Symbol.for('aipart.cancel'))
              reject(Object.assign(Error('已取消'), { name: 'AbortPromptError' }));
            else resolve(value);
          },
        },
      });
    });

  mount();

  return {
    interactive: true,
    choose: (message, choices, selected) =>
      ask({ type: 'choose', message, choices, selected }),
    search: (message, choices) =>
      ask({ type: 'choose', message, choices, searchable: true }),
    pick: (message, choices, { required = true } = {}) =>
      ask({ type: 'pick', message, choices, required }),
    input: (message, { optional = false } = {}) =>
      ask({ type: 'input', message, optional }),
    secret: (message) => ask({ type: 'input', message, secret: true }),
    confirm: (message) => ask({ type: 'confirm', message, initial: false }),
    heading(title, detail) {
      update({ page: title, hint: detail ? stripAnsi(detail) : '' });
    },
    panel(title, lines) {
      flushTimeline();
      const tone = /失败|未完成|没有完成|拒绝|错误/.test(title)
        ? 'err'
        : /完成|已保存|已连接/.test(title)
          ? 'ok'
          : undefined;
      pushLog({ kind: 'panel', title, lines: lines.map(String), tone });
    },
    notify(text) {
      const value = stripAnsi(text);
      const phase = value.match(/^\s*([✓▸]) 第 (\d+)\/(\d+) 步 · (.+?)(（上次已完成）)?$/);
      if (phase) {
        flushTimeline();
        const index = Number(phase[2]) - 1;
        update({
          steps: {
            index,
            total: Number(phase[3]),
            label: phase[4],
            done: Boolean(phase[5]),
          },
        });
        pushLog({ kind: 'phase', text: '第 ' + phase[2] + '/' + phase[3] + ' 步 · ' + phase[4] + (phase[5] ?? ''), skipped: Boolean(phase[5]) });
        return;
      }
      const trimmed = value.trim();
      if (!trimmed) return;
      const kind = trimmed.startsWith('◇')
        ? 'tool'
        : trimmed.startsWith('◆ 写入')
          ? 'write'
          : trimmed.startsWith('◆ 执行')
            ? 'command'
            : trimmed.startsWith('↺')
              ? 'retry'
              : trimmed.startsWith('✓')
                ? 'done'
                : 'text';
      const body = trimmed.replace(/^[◇◆↺✓]\s*/, '');
      update({ timeline: [...state.timeline, { kind, text: body }].slice(-200) });
      if (kind === 'done' && state.steps)
        update({ steps: { ...state.steps, done: true } });
    },
    async progress(label, task) {
      update({ busy: label });
      try {
        return await task();
      } finally {
        update({ busy: null });
      }
    },
    status(text) {
      update({ status: text });
    },
    clearSteps() {
      update({ steps: null });
    },
    async suspend(task) {
      flushTimeline();
      unmount();
      printTranscript();
      try {
        return await task();
      } finally {
        mount();
      }
    },
    close() {
      flushTimeline();
      unmount();
      printTranscript();
    },
  };
}
