// 全屏终端界面：固定页头、步骤行、主区域、状态栏，原地刷新。
// 接口与 plain.js 相同，业务代码不感知用的是哪一种。
import { createElement as h, useEffect, useState } from 'react';
import htm from 'htm';
import { createTheme, petals, brand } from './theme.js';
import { createLogoFrame, lidsAt } from './logo.js';
import { version } from '../version.js';
import { t } from '../i18n/index.js';

const html = htm.bind(h);
const hex = Object.fromEntries(
  Object.entries(brand).map(([name, spec]) => [name, spec.hex]),
);
const quadrants = [' ', '▘', '▝', '▀', '▖', '▌', '▞', '▛', '▗', '▚', '▐', '▜', '▄', '▙', '▟', '█'];
// 标志固定为 32 列宽、14 行高，与原始设计一致，不随终端缩放。
const logoWidth = 32;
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

// 按显示宽度折行，宽字符算两列。界面自己折行，才能准确算出每条记录占几行。
function wrapText(text, max) {
  const out = [];
  for (const paragraph of String(text ?? '').split('\n')) {
    let line = '';
    for (const char of paragraph) {
      if (width(line + char) > max) {
        out.push(line);
        line = char.trimStart();
      } else line += char;
    }
    out.push(line);
  }
  return out;
}

// 单行记录里的换行（比如 heredoc 命令）只保留第一行。
const firstLine = (text) => {
  const lines = String(text ?? '').split('\n');
  return lines.length > 1 ? lines[0] + ' …' : lines[0];
};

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
    // AI 读文件、搜索之类的操作只在固定的一行显示最新一条，不进时间线。
    activity: null,
  };
  const listeners = new Set();
  const update = (patch) => {
    Object.assign(state, typeof patch === 'function' ? patch(state) : patch);
    for (const listener of listeners) listener({ ...state });
  };
  const keep = 400;
  // clear() 清掉的记录挪到这里，退出时和画面上剩下的一起打印。
  const transcript = [];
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
            (run, i) => html`<${Text} key=${i} color=${color ? run.fg : undefined}>${run.text}<//>`,
          )}<//>`,
        )}
      <//>`;
  }

  function Splash({ columns }) {
    const showMark = color && columns >= 60;
    return html`
      <${Box} paddingX=${2} paddingY=${1} gap=${3} alignItems="center">
        ${showMark ? html`<${Logo} size=${logoWidth} />` : null}
        <${Box} flexDirection="column">
          <${Box} gap=${1}><${Wordmark} /><${Text} color=${c('dim')}>${version}<//><//>
          ${project ? html`<${Text}>${project}${branch ? html`<${Text} color=${c('dim')}> · ${branch}<//>` : ''}<//>` : null}
          <${Text} color=${c('dim')}>${t('ui.tagline')}<//>
          <${Box} marginTop=${1}><${Text} color=${c('dim')}>${t('ui.pressAnyKey')}<//><//>
        <//>
      <//>`;
  }

  function Header({ columns }) {
    const right = [project, branch].filter(Boolean).join(' · ');
    return html`
      <${Box} justifyContent="space-between" paddingX=${1} borderStyle="single" flexShrink=${0}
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
      <${Box} paddingX=${1} gap=${1} flexShrink=${0}>
        <${Box} gap=${0}>${blocks}<//>
        <${Text}>${t('ui.step', { index: steps.index + 1, total: steps.total, label: steps.label })}<//>
      <//>`;
  }

  // 每条记录先排成固定的若干行，界面高度按行数精确分配，内容再多也不会挤压菜单。
  function entryRows(entry, columns) {
    const room = Math.max(20, columns - 4);
    if (entry.kind === 'panel')
      return [
        '',
        { text: truncate(entry.title, room), bold: true, tone: entry.tone },
        ...entry.lines.flatMap((line) =>
          wrapText(stripAnsi(line), room - 2).map((part) => ({ text: '  ' + part })),
        ),
      ];
    if (entry.kind === 'phase')
      return [
        '',
        {
          text: truncate(entry.text, room - 2),
          bold: true,
          glyph: entry.skipped ? '✓ ' : '▸ ',
          glyphTone: entry.skipped ? 'ok' : 'orange',
        },
      ];
    const glyph = { tool: '·', write: '+', command: '$', ask: '?', retry: '↺', done: '✓', text: ' ' }[entry.kind] ?? ' ';
    const tone = { tool: 'dim', write: 'amber', command: 'amber', ask: 'info', retry: 'warn', done: 'ok', text: 'dim' }[entry.kind];
    return [
      {
        text: truncate(firstLine(stripAnsi(entry.text)), Math.max(10, room - 6)),
        glyph: '  ' + glyph + '  ',
        glyphTone: tone,
        tone: entry.kind === 'tool' || entry.kind === 'text' ? 'dim' : undefined,
      },
    ];
  }

  function LogRow({ row }) {
    if (!row) return html`<${Text}> <//>`;
    return html`<${Text} wrap="truncate">${row.glyph ? html`<${Text} color=${c(row.glyphTone)}>${row.glyph}<//>` : ''}<${Text} bold=${Boolean(row.bold)} color=${row.tone ? c(row.tone) : undefined}>${row.text}<//><//>`;
  }

  // 选项不加边框：边框遇到宽字符折行时会把光标挤掉。每个选项固定一行，放不下就截断。
  function optionLine(item, columns, nameWidth) {
    const room = Math.max(10, columns - 6);
    const nameMax = Math.min(nameWidth, Math.max(8, Math.floor(room * 0.5)));
    const name = truncate(item.name, nameMax);
    const descRoom = room - width(name) - 2;
    const description = item.description && descRoom >= 8 ? truncate(stripAnsi(item.description), descRoom) : '';
    return { name, pad: ' '.repeat(Math.max(2, nameMax - width(name) + 2)), description };
  }

  function Choose({ prompt, onDone, columns }) {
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
    const nameWidth = Math.max(...shown.map((item) => width(item.name)), 0);
    return html`
      <${Box} flexDirection="column">
        <${Text} bold wrap="truncate">${truncate(prompt.message, columns - 4)}<//>
        ${prompt.searchable ? html`<${Text}>${t('ui.search', { query })}<${Text} color=${c('orange')}>▏<//><//>` : null}
        ${shown.slice(offset, offset + visible).map((item, i) => {
          const at = offset + i === safe;
          const line = optionLine(item, columns, nameWidth);
          return html`
            <${Text} key=${String(item.value) + i} wrap="truncate">
              <${Text} color=${c('orange')}>${at ? '❯ ' : '  '}<//>
              <${Text} bold=${at} color=${at ? c('orange') : undefined}>${line.name}<//>
              <${Text} color=${c('dim')}>${line.description ? line.pad + line.description : ''}<//>
            <//>`;
        })}
        ${shown.length > visible ? html`<${Text} color=${c('dim')}>${t('ui.total', { count: shown.length })}<//>` : null}
        ${!shown.length ? html`<${Text} color=${c('dim')}>${t('ui.noMatch')}<//>` : null}
      <//>`;
  }

  function Pick({ prompt, onDone, columns }) {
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
        if (prompt.required && !checked.size) setError(t('ui.pickRequired'));
        else onDone(prompt.choices.filter((item) => checked.has(item.value)).map((item) => item.value));
      } else if (key.escape) onDone(Symbol.for('aipart.cancel'));
    });
    const nameWidth = Math.max(...prompt.choices.map((item) => width(item.name)), 0);
    return html`
      <${Box} flexDirection="column">
        <${Text} bold wrap="truncate">${truncate(prompt.message, columns - 4)}<//>
        ${prompt.choices.map((item, i) => {
          const line = optionLine(item, columns - 2, nameWidth);
          return html`
            <${Text} key=${String(item.value)} wrap="truncate">
              <${Text} color=${c('orange')}>${i === index ? '❯ ' : '  '}<//>
              <${Text} color=${checked.has(item.value) ? c('ok') : c('dim')}>${checked.has(item.value) ? '◉ ' : '○ '}<//>
              <${Text} bold=${i === index}>${line.name}<//>
              <${Text} color=${c('dim')}>${line.description ? line.pad + line.description : ''}<//>
            <//>`;
        })}
        ${error ? html`<${Text} color=${c('err')}>${error}<//>` : null}
      <//>`;
  }

  function Input({ prompt, onDone }) {
    const [value, setValue] = useState('');
    const [error, setError] = useState('');
    useInput((input, key) => {
      if (key.return) {
        if (!prompt.optional && !value.trim()) setError(t('ui.required'));
        else onDone(value);
      } else if (key.escape) onDone(Symbol.for('aipart.cancel'));
      else if (key.backspace || key.delete) setValue((v) => [...v].slice(0, -1).join(''));
      else if (input && !key.ctrl && !key.meta && !key.upArrow && !key.downArrow && !key.leftArrow && !key.rightArrow && !key.tab)
        setValue((v) => v + input);
    });
    const shown = prompt.secret ? '•'.repeat([...value].length) : value;
    return html`
      <${Box} flexDirection="column">
        <${Text} bold wrap="truncate">${prompt.message}<//>
        <${Text} wrap="truncate"><${Text} color=${c('orange')}>› <//>${shown}<${Text} color=${c('orange')}>▏<//><//>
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
      <${Box} gap=${2}>
        <${Text} bold wrap="truncate">${prompt.message}<//>
        <${Text} inverse=${yes} color=${yes ? c('orange') : undefined}>${t('ui.yes')}<//>
        <${Text} inverse=${!yes} color=${!yes ? c('orange') : undefined}>${t('ui.no')}<//>
      <//>`;
  }

  function keysFor(prompt) {
    if (!prompt) return state.busy ? t('ui.keys.interrupt') : '';
    if (prompt.type === 'choose')
      return prompt.searchable ? t('ui.keys.search') : t('ui.keys.choose');
    if (prompt.type === 'pick') return t('ui.keys.pick');
    if (prompt.type === 'confirm') return t('ui.keys.confirm');
    return t('ui.keys.input');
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
    // 标志在每个画面都显示，尺寸固定。终端够宽时放在时间线右侧，否则放在时间线上方。
    // AI 工作时开合，等你操作或空闲时停在打开状态。
    const logoRowsCount = Math.ceil((logoWidth * 0.82) / 2);
    const sideLogo = columns >= logoWidth + 48;
    const topLogo = !sideLogo;
    const logColumns = sideLogo ? columns - logoWidth - 4 : columns;
    const running = !view.prompt && Boolean(view.busy || (view.steps && !view.steps.done));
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
        ? 1
        : prompt.type === 'input'
          ? 3
          : Math.min(12, prompt.choices.length) + 1 + (prompt.searchable ? 1 : 0) + (prompt.choices.length > 12 ? 1 : 0) + (prompt.type === 'pick' ? 1 : 0);
    const activity = view.activity && !prompt ? view.activity : null;
    const reserved = 4 + (topLogo ? logoRowsCount + 1 : 0) + (view.steps ? 1 : 0) + (view.busy ? 1 : 0) + (activity ? 1 : 0) + (prompt ? 1 : 0) + promptRows;
    const room = Math.max(4, rows - reserved);
    // 从最新的记录往前取，正好填满剩余的行数，最早的一条放不下时只保留它的末尾几行。
    const entries = [...view.log, ...view.timeline];
    const visible = [];
    for (let i = entries.length - 1; i >= 0 && visible.length < room; i--) {
      const lines = entryRows(entries[i], logColumns);
      visible.unshift(...lines.slice(Math.max(0, lines.length - (room - visible.length))));
    }
    if (visible[0] === '') visible.shift();
    const spin = view.busy
      ? html`<${Box} paddingX=${1} flexShrink=${0}><${Text} color=${c(petals[tick % 5])}>◆ <//><${Text} color=${c('dim')}>${view.busy}<//><//>`
      : null;
    return html`
      <${Box} flexDirection="column" width=${columns} height=${Math.max(8, rows - 1)}>
        <${Header} columns=${columns} />
        ${view.steps ? html`<${Steps} steps=${view.steps} tick=${tick} />` : null}
        ${topLogo ? html`<${Box} paddingX=${1} paddingTop=${1} flexShrink=${0}><${Logo} size=${logoWidth} running=${running} /><//>` : null}
        <${Box} flexGrow=${1} flexShrink=${1} minHeight=${0} paddingX=${1} overflow="hidden">
          <${Box} flexDirection="column" flexGrow=${1} overflow="hidden" justifyContent="flex-end">
            ${visible.map((row, i) => html`<${LogRow} key=${i} row=${row} />`)}
          <//>
          ${sideLogo ? html`<${Box} paddingLeft=${2} paddingTop=${1} flexShrink=${0}><${Logo} size=${logoWidth} running=${running} /><//>` : null}
        <//>
        ${activity ? html`<${Box} paddingX=${1} flexShrink=${0}><${Text} color=${c('dim')} wrap="truncate">  ·  ${truncate(activity.text, Math.max(20, columns - 8))}${activity.count > 1 ? t('ui.activityCount', { count: activity.count }) : ''}<//><//>` : null}
        ${spin}
        ${prompt ? html`<${Box} paddingX=${1} marginTop=${1} flexDirection="column" flexShrink=${0}>
          ${prompt.type === 'choose' ? html`<${Choose} prompt=${prompt} onDone=${done} columns=${columns} />` : null}
          ${prompt.type === 'pick' ? html`<${Pick} prompt=${prompt} onDone=${done} columns=${columns} />` : null}
          ${prompt.type === 'input' ? html`<${Input} prompt=${prompt} onDone=${done} />` : null}
          ${prompt.type === 'confirm' ? html`<${Confirm} prompt=${prompt} onDone=${done} />` : null}
        <//>` : null}
        <${Box} justifyContent="space-between" paddingX=${1} borderStyle="single" flexShrink=${0}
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
    for (const entry of [...transcript, ...state.log].slice(-2000)) {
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
      process.stdout.write(t('ui.interrupt.exited') + '\n');
      process.exit(130);
    }
    pushLog({
      kind: 'panel',
      title: t('ui.interrupt.title'),
      lines: [t('ui.interrupt.body')],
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
              reject(Object.assign(Error(t('ui.cancelled')), { name: 'ExitPromptError' }));
            else if (value === Symbol.for('aipart.cancel'))
              reject(Object.assign(Error(t('ui.cancelled')), { name: 'AbortPromptError' }));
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
    // tone 由调用方给出（ok / err / warn），不再从标题文字里猜。
    panel(title, lines, tone) {
      flushTimeline();
      pushLog({ kind: 'panel', title, lines: lines.map(String), tone });
    },
    phase({ index, total, label, skipped = false }) {
      flushTimeline();
      update({ steps: { index, total, label, done: Boolean(skipped) }, activity: null });
      pushLog({
        kind: 'phase',
        text: t('ui.step', { index: index + 1, total, label }) + (skipped ? t('ui.stepSkipped') : ''),
        skipped: Boolean(skipped),
      });
    },
    // kind 由调用方给出；没给时按行首图标判断，◆ 默认当作写入。
    notify(text, kind) {
      const trimmed = stripAnsi(text).trim();
      if (!trimmed) return;
      kind ??= trimmed.startsWith('◇')
        ? 'tool'
        : trimmed.startsWith('◆')
          ? 'write'
          : trimmed.startsWith('↺')
            ? 'retry'
            : trimmed.startsWith('✓')
              ? 'done'
              : 'text';
      const body = trimmed.replace(/^[◇◆↺✓]\s*/, '');
      // 读文件、搜索等只是过程，覆盖在固定的一行；写文件、执行命令和结果才进时间线。
      if (kind === 'tool' || kind === 'text') {
        update({ activity: { text: body, count: (state.activity?.count ?? 0) + 1 } });
        return;
      }
      update({ timeline: [...state.timeline, { kind, text: body }].slice(-200) });
      if (kind === 'done' && state.steps)
        update({ steps: { ...state.steps, done: true }, activity: null });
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
      update({ steps: null, activity: null });
    },
    // 清空画面上的记录，开始新任务或回到控制台时调用。退出时打印的完整记录不受影响。
    clear() {
      flushTimeline();
      transcript.push(...state.log);
      update({ log: [], timeline: [], steps: null, activity: null });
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
