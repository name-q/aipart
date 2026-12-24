// 全屏终端界面：固定页头、步骤行、主区域、状态栏，原地刷新。
// 接口与 plain.js 相同，业务代码不感知用的是哪一种。
import { createElement as h, useEffect, useMemo, useState } from 'react';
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
// 界面配色按用途取 logo 的花瓣色，不用灰色：灰字和灰线在很多终端上看不清。
//   primary  主色：光标、选中项、当前步骤、提示符
//   accent   强调：写文件、执行命令、标题里的工具名
//   muted    次要文字：说明、提示、状态栏，用最浅的米白，仍然清楚
//   rule     分隔线和未开始的步骤
// ok / warn / err 只用在结果上，和品牌色区分开。
const semantic = {
  primary: '#fc9c24',
  accent: '#fcc054',
  muted: '#f8e8c0',
  rule: '#fc780c',
  ok: '#7ccf8a',
  warn: '#fcc054',
  err: '#ff7a6b',
  info: '#8fb8ff',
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
      if (width(line + char) <= max) {
        line += char;
        continue;
      }
      // 英文在空格处断开，不把单词拆成两半；中文和没有空格的长串按字符断开。
      const space = line.lastIndexOf(' ');
      if (char !== ' ' && /[\x21-\x7e]/.test(char) && space > 0 && /[\x21-\x7e]$/.test(line)) {
        out.push(line.slice(0, space).trimEnd());
        line = line.slice(space + 1) + char;
      } else {
        out.push(line);
        line = char.trimStart();
      }
    }
    out.push(line);
  }
  return out;
}

// 单行记录里的换行只保留第一行。内联脚本（python3 - <<'PY'、node <<'JS' 之类）
// 第一行看不出在做什么，换成「运行 python3 脚本」这样的说法。
const firstLine = (text) => {
  const lines = String(text ?? '').split('\n');
  const script = lines[0].match(/^(.*?)\b(python3?|node|bash|sh|ruby|perl)\b[^<]*<<-?\s*['"]?\w+['"]?/);
  if (script) return script[1] + t('ui.runScript', { tool: script[2] });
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
    // AI 读文件、搜索之类的操作在底部一闪而过，不进时间线。
    // 每收到一条过程记录加一，Ticker 靠它知道有新内容。
    ticker: 0,
  };
  const listeners = new Set();
  const update = (patch) => {
    Object.assign(state, typeof patch === 'function' ? patch(state) : patch);
    for (const listener of listeners) listener({ ...state });
  };
  const keep = 400;
  // 等着在底部轮播的过程记录，Ticker 播一条取一条。
  const tickerQueue = [];
  // clear() 清掉的记录挪到这里，中途中断退出时和画面上剩下的一起打印。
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
          <${Box} gap=${1}><${Wordmark} /><${Text} color=${c('muted')}>${version}<//><//>
          ${project ? html`<${Text}>${project}${branch ? html`<${Text} color=${c('muted')}> · ${branch}<//>` : ''}<//>` : null}
          <${Text} color=${c('muted')}>${t('ui.tagline')}<//>
          <${Box} marginTop=${1}><${Text} color=${c('muted')}>${t('ui.pressAnyKey')}<//><//>
        <//>
      <//>`;
  }

  function Header({ columns }) {
    const right = [project, branch].filter(Boolean).join(' · ');
    return html`
      <${Box} justifyContent="space-between" paddingX=${1} borderStyle="single" flexShrink=${0}
        borderTop=${false} borderLeft=${false} borderRight=${false}
        borderColor=${c('rule')}>
        <${Box} gap=${2}><${Wordmark} /><${Text} color=${c('muted')}>${state.page}<//><//>
        ${columns >= 60 ? html`<${Text} color=${c('muted')}>${truncate(right, columns - 30)}<//>` : null}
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
          ? c('primary')
          : c('rule');
      const blink = now && !noAnimation && tick % 2;
      blocks.push(
        html`<${Text} key=${i} color=${blink ? c('accent') : fill}
          >${color ? '▬▬▬' : done ? '■■■' : now ? '▶▶▶' : '···'}<//
        >`,
      );
    }
    return html`
      <${Box} paddingX=${1} gap=${1} flexShrink=${0}>
        <${Box} gap=${0}>${blocks}<//>
        <${Text} wrap="wrap">${t('ui.step', { index: steps.index + 1, total: steps.total, label: steps.label })}<//>
      <//>`;
  }

  // 每条记录先排成固定的若干行，界面高度按行数精确分配，内容再多也不会挤压菜单。
  function entryRows(entry, columns) {
    const room = Math.max(20, columns - 4);
    if (entry.kind === 'panel')
      return [
        '',
        ...wrapText(entry.title, room).map((part) => ({ text: part, bold: true, tone: entry.tone })),
        ...entry.lines.flatMap((line) =>
          wrapText(stripAnsi(line), room - 2).map((part) => ({ text: '  ' + part })),
        ),
      ];
    if (entry.kind === 'phase')
      return [
        '',
        ...wrapText(entry.text, room - 2).map((part, i) => ({
          text: part,
          bold: true,
          glyph: i ? '  ' : entry.skipped ? '✓ ' : '▸ ',
          glyphTone: entry.skipped ? 'ok' : 'orange',
        })),
      ];
    const glyph = { tool: '·', write: '+', command: '$', ask: '?', retry: '↺', done: '✓', text: ' ' }[entry.kind] ?? ' ';
    const tone = { tool: 'muted', write: 'accent', command: 'accent', ask: 'info', retry: 'warn', done: 'ok', text: 'muted' }[entry.kind];
    return [
      {
        text: truncate(firstLine(stripAnsi(entry.text)), Math.max(10, room - 6)),
        glyph: '  ' + glyph + '  ',
        glyphTone: tone,
        tone: entry.kind === 'tool' || entry.kind === 'text' ? 'muted' : undefined,
      },
    ];
  }

  // 读文件、搜索这类过程只在底部一闪而过：新的一条从下面滑上来，停一下再淡出。
  // 不循环：队列里的播完就消失，AI 动作很快时只播最新的几条，跟得上节奏。
  const tickerFrames = 6;
  const tickerHold = 700;
  function Ticker({ queue, pending, columns }) {
    const [current, setCurrent] = useState(null);
    const [frame, setFrame] = useState(0);
    useEffect(() => {
      if (current || !queue.length) return undefined;
      // 同一时刻到了好几条时只播最新的一条，后面的照常排队；积压太多时跳过旧的。
      const next = queue.splice(0, queue.length > 3 ? queue.length - 2 : 1).at(-1);
      setCurrent(next);
      setFrame(0);
      return undefined;
    }, [current, pending]);
    useEffect(() => {
      if (!current) return undefined;
      if (noAnimation) {
        const timer = setTimeout(() => setCurrent(null), tickerHold);
        return () => clearTimeout(timer);
      }
      const step = frame < tickerFrames / 2 ? 40 : frame === tickerFrames / 2 ? tickerHold : 60;
      const timer = setTimeout(() => {
        if (frame >= tickerFrames) setCurrent(null);
        else setFrame((value) => value + 1);
      }, step);
      return () => clearTimeout(timer);
    }, [current, frame]);
    if (!current) return html`<${Text}> <//>`;
    // 进场：从花瓣深色过渡到主色；退场：淡到米白再消失。
    const enter = ['ember', 'deep', 'primary'];
    const leave = ['primary', 'accent', 'muted', 'muted'];
    const tone = noAnimation ? 'primary' : frame < 3 ? enter[frame] : leave[frame - 3];
    const shift = noAnimation ? 0 : Math.max(0, 2 - frame);
    return html`<${Text} wrap="truncate">${' '.repeat(2 + shift)}<${Text} color=${c(tone)}>›<//> <${Text} color=${c(tone === 'primary' ? 'muted' : tone)}>${truncate(current, Math.max(20, columns - 10 - shift))}<//><//>`;
  }

  function LogRow({ row }) {
    if (!row) return html`<${Text}> <//>`;
    return html`<${Text} wrap="truncate">${row.glyph ? html`<${Text} color=${c(row.glyphTone)}>${row.glyph}<//>` : ''}<${Text} bold=${Boolean(row.bold)} color=${row.tone ? c(row.tone) : undefined}>${row.text}<//><//>`;
  }

  // 选项不加边框：边框遇到宽字符折行时会把光标挤掉。
  // 选项名完整显示，放不下就折行；说明放得下时跟在名字后面，放不下时换到下一行。
  // 每个选项先排成确定的行数，界面按行数分配高度，光标不会错位。
  function optionRows(item, columns, nameWidth, prefix) {
    const room = Math.max(10, columns - 2 - prefix);
    const nameCol = Math.min(nameWidth, Math.floor(room * 0.5));
    const name = String(item.name);
    const description = item.description ? stripAnsi(item.description) : '';
    if (width(name) <= nameCol && (!description || nameCol + 2 + width(description) <= room))
      return [{ name, pad: ' '.repeat(nameCol - width(name) + 2), description }];
    return [
      ...wrapText(name, room).map((part) => ({ name: part })),
      ...(description ? wrapText(description, room - 2).map((part) => ({ description: '  ' + part })) : []),
    ];
  }

  const markFirst = (rows) => rows.map((row, i) => ({ ...row, first: i === 0 }));

  // 从选中项往前后扩展，取出放得进 limit 行的一段选项。
  function optionWindow(layouts, selected, limit) {
    let start = selected;
    let end = selected + 1;
    let used = layouts[selected]?.length ?? 0;
    for (;;) {
      const before = start > 0 && used + layouts[start - 1].length <= limit;
      if (before) used += layouts[--start].length;
      const after = end < layouts.length && used + layouts[end].length <= limit;
      if (after) used += layouts[end++].length;
      if (!before && !after) return { start, end };
    }
  }

  function OptionLine({ row, at, mark }) {
    const head = row.name !== undefined && (row.first ?? true);
    return html`<${Text} wrap="truncate">
      <${Text} color=${c('primary')}>${head && at ? '❯ ' : '  '}<//>
      ${mark ? html`<${Text} color=${mark.color}>${head ? mark.text : '  '}<//>` : ''}
      ${row.name !== undefined ? html`<${Text} bold=${at} color=${at ? c('primary') : undefined}>${row.name}<//>` : ''}
      <${Text} color=${c('muted')}>${row.description ? (row.pad ?? '') + row.description : ''}<//>
    <//>`;
  }

  function Choose({ prompt, onDone, columns, limit }) {
    const items = prompt.choices;
    const start = Math.max(
      0,
      items.findIndex((item) => item.value === prompt.selected),
    );
    const [index, setIndex] = useState(start);
    const [query, setQuery] = useState('');
    // 带序号的列表：直接输入序号跳到那一项，例如 11 或 2。
    const [digits, setDigits] = useState('');
    const jump = (text) => {
      const at = items.findIndex((item) => item.no === Number(text));
      if (at >= 0) setIndex(at);
    };
    const shown = prompt.searchable
      ? items.filter((item) =>
          [item.name, item.description ?? ''].some((text) =>
            String(text).toLowerCase().includes(query.toLowerCase()),
          ),
        )
      : items;
    const safe = Math.min(index, Math.max(0, shown.length - 1));
    useInput((input, key) => {
      if (prompt.numbered && /^\d+$/.test(input ?? '')) {
        const next = (digits + input).slice(-4);
        setDigits(next);
        jump(next);
        return;
      }
      if (prompt.numbered && key.backspace && digits) {
        const next = digits.slice(0, -1);
        setDigits(next);
        if (next) jump(next);
        return;
      }
      setDigits('');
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
    const nameWidth = Math.max(...shown.map((item) => width(item.name)), 0);
    const layouts = shown.map((item) => markFirst(optionRows(item, columns, nameWidth, 2)));
    const { start: from, end: to } = optionWindow(layouts, safe, limit);
    return html`
      <${Box} flexDirection="column">
        ${wrapText(prompt.message, columns - 2).map((line, i) => html`<${Text} key=${'m' + i} bold>${line}<//>`)}
        ${prompt.searchable ? html`<${Text} wrap="truncate">${t('ui.search', { query })}<${Text} color=${c('primary')}>▏<//><//>` : null}
        ${prompt.numbered ? html`<${Text} color=${c('muted')} wrap="truncate">${digits ? t('ui.jumpTo', { no: digits }) : t('ui.jumpHint')}<//>` : null}
        ${layouts.slice(from, to).flatMap((rows, i) =>
          rows.map((row, r) => html`<${OptionLine} key=${String(shown[from + i].value) + ':' + r} row=${row} at=${from + i === safe} />`),
        )}
        ${shown.length > to - from ? html`<${Text} color=${c('muted')}>${t('ui.total', { count: shown.length })}<//>` : null}
        ${!shown.length ? html`<${Text} color=${c('muted')}>${t('ui.noMatch')}<//>` : null}
      <//>`;
  }

  function Pick({ prompt, onDone, columns, limit }) {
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
    const layouts = prompt.choices.map((item) => markFirst(optionRows(
      prompt.focusDescription ? { name: item.name } : item, columns, nameWidth, 4,
    )));
    const details = prompt.focusDescription && prompt.choices[index]?.description
      ? wrapText(stripAnsi(prompt.choices[index].description), columns - 4).slice(0, Math.min(6, limit - 1))
      : [];
    const { start: from, end: to } = optionWindow(layouts, index, limit - details.length);
    return html`
      <${Box} flexDirection="column">
        ${wrapText(prompt.message, columns - 2).map((line, i) => html`<${Text} key=${'m' + i} bold>${line}<//>`)}
        ${layouts.slice(from, to).flatMap((rows, i) => {
          const item = prompt.choices[from + i];
          const on = checked.has(item.value);
          return rows.map((row, r) => html`<${OptionLine} key=${String(item.value) + ':' + r} row=${row} at=${from + i === index}
            mark=${{ text: on ? '◉ ' : '○ ', color: on ? c('ok') : c('muted') }} />`);
        })}
        ${details.map((line, i) => html`<${Text} key=${'d' + i} color=${c('muted')} wrap="truncate">${'  ' + line}<//>`)}
        ${error ? html`<${Text} color=${c('err')}>${error}<//>` : null}
      <//>`;
  }

  // 输入框按宽度折行，写多长都完整显示。第一行前面是「› 」，后面的行对齐到同一列。
  function inputLines(prompt, columns) {
    const value = prompt.value ?? '';
    const shown = prompt.secret ? '•'.repeat([...value].length) : value;
    return wrapText(shown + '▏', Math.max(10, columns - 4));
  }

  function Input({ prompt, onDone, columns }) {
    const value = prompt.value ?? '';
    const [error, setError] = useState('');
    const setValue = (next) => {
      const current = state.prompt?.value ?? '';
      update({ prompt: { ...state.prompt, value: typeof next === 'function' ? next(current) : next } });
    };
    useInput((input, key) => {
      if (key.return) {
        if (!prompt.optional && !value.trim()) setError(t('ui.required'));
        else onDone(value);
      } else if (key.escape) onDone(Symbol.for('aipart.cancel'));
      else if (key.backspace || key.delete) setValue((v) => [...v].slice(0, -1).join(''));
      else if (input && !key.ctrl && !key.meta && !key.upArrow && !key.downArrow && !key.leftArrow && !key.rightArrow && !key.tab) {
        setValue((v) => v + input.replace(/[\r\n]+/g, ' '));
        if (error) setError('');
      }
    });
    const lines = inputLines(prompt, columns);
    return html`
      <${Box} flexDirection="column">
        ${wrapText(prompt.message, columns - 2).map((line, i) => html`<${Text} key=${'m' + i} bold>${line}<//>`)}
        ${lines.map((line, i) => {
          const last = i === lines.length - 1;
          const body = last ? line.slice(0, -1) : line;
          return html`<${Text} key=${'v' + i}><${Text} color=${c('primary')}>${i === 0 ? '› ' : '  '}<//>${body}${last ? html`<${Text} color=${c('primary')}>▏<//>` : ''}<//>`;
        })}
        ${error ? html`<${Text} color=${c('err')}>${error}<//>` : null}
      <//>`;
  }

  function PagedPanel({ entry, columns, room }) {
    const lines = useMemo(() => entryRows(entry, columns).slice(1), [entry, columns]);
    const [index, setIndex] = useState(0);
    const size = Math.max(1, lines.length > room ? room - 1 : room);
    const pages = Math.ceil(lines.length / size);
    const page = Math.min(index, pages - 1);
    useInput((_, key) => {
      if (key.upArrow) setIndex(Math.max(0, page - 1));
      if (key.downArrow) setIndex(Math.min(pages - 1, page + 1));
    });
    return html`<${Box} flexDirection="column">
      ${lines.slice(page * size, (page + 1) * size).map((row, i) => html`<${LogRow} key=${i} row=${row} />`)}
      ${pages > 1 ? html`<${Text} color=${c('muted')}>↑↓ ${page + 1}/${pages}<//>` : null}
    <//>`;
  }

  function Confirm({ prompt, onDone, columns }) {
    const [yes, setYes] = useState(Boolean(prompt.initial));
    useInput((input, key) => {
      if (key.leftArrow || key.rightArrow || key.tab) setYes((v) => !v);
      else if (input === 'y') onDone(true);
      else if (input === 'n') onDone(false);
      else if (key.return) onDone(yes);
      else if (key.escape) onDone(false);
    });
    return html`
      <${Box} flexDirection="column">
        ${wrapText(prompt.message, columns - 2).map((line, i) => html`<${Text} key=${'m' + i} bold>${line}<//>`)}
        <${Box} gap=${2}>
          <${Text} inverse=${yes} color=${yes ? c('primary') : undefined}>${t('ui.yes')}<//>
          <${Text} inverse=${!yes} color=${!yes ? c('primary') : undefined}>${t('ui.no')}<//>
        <//>
      <//>`;
  }

  function keysFor(prompt) {
    if (!prompt) return state.busy ? t('ui.keys.interrupt') : '';
    if (prompt.type === 'choose')
      return prompt.searchable ? t('ui.keys.search') : prompt.numbered ? t('ui.keys.numbered') : t('ui.keys.choose');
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
    // 关了动画也要每秒刷新一次计时，否则看不出命令还在跑。
    useEffect(() => {
      if (!noAnimation || !view.working) return undefined;
      const timer = setInterval(() => setTick((t) => t + 1), 1000);
      return () => clearInterval(timer);
    }, [Boolean(view.working)]);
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
    // 翻页预览时为正文留出整个区域。其他画面将标志放在时间线右侧或上方。
    // AI 工作时开合，等你操作或空闲时停在打开状态。
    const logoRowsCount = Math.ceil((logoWidth * 0.82) / 2);
    const preview = view.prompt?.preview;
    const sideLogo = !preview && columns >= logoWidth + 48;
    const topLogo = !preview && !sideLogo;
    const logColumns = sideLogo ? columns - logoWidth - 4 : columns;
    const running = !view.prompt && Boolean(view.busy || view.working || (view.steps && !view.steps.done));
    if (view.splash && rows >= 16)
      return html`<${Box} flexDirection="column" width=${columns}><${Splash} columns=${columns} /><//>`;

    const prompt = view.prompt;
    const done = (value) => {
      const resolve = prompt.resolve;
      update({ prompt: null });
      resolve(value);
    };
    // 菜单的行数和 Choose / Pick 的排版用同一套计算，保证预留的高度正好够用。
    const stepRows = view.steps ? wrapText(t('ui.step', { index: view.steps.index + 1, total: view.steps.total, label: view.steps.label }), columns - 2 - (view.steps.total * 3 + 1)).length : 0;
    const messageRows = prompt ? wrapText(prompt.message, columns - 2).length : 0;
    const fixedRows = 4 + (topLogo ? logoRowsCount + 1 : 0) + stepRows;
    // 菜单优先：先保证选项放得下，剩下的行才给时间线。
    const optionLimit = Math.max(3, Math.min(18, rows - fixedRows - messageRows - 4));
    const optionTotal = prompt?.choices
      ? (() => {
          const nameWidth = Math.max(...prompt.choices.map((item) => width(item.name)), 0);
          return prompt.choices.reduce((sum, item) => sum + optionRows(item, columns, nameWidth, prompt.type === 'pick' ? 4 : 2).length, 0);
        })()
      : 0;
    const promptRows = !prompt
      ? 0
      : prompt.type === 'confirm'
        ? messageRows + 1
        : prompt.type === 'input'
          ? messageRows + inputLines(prompt, columns).length + 1
          : messageRows + Math.min(optionLimit, optionTotal) + (prompt.searchable || prompt.numbered ? 1 : 0) + 1 + (prompt.type === 'pick' ? 1 : 0);
        // AI 工作时底部留一行给过程轮播，等你操作时不占位置。
    const tickerRow = !prompt && Boolean(view.steps || view.busy);
    const reserved = fixedRows + (view.busy || (!prompt && view.working) ? 1 : 0) + (tickerRow ? 1 : 0) + (prompt ? 1 : 0) + promptRows;
    const room = Math.max(prompt ? 0 : 4, rows - reserved - (preview ? 1 : 0));
    // 从最新的记录往前取，正好填满剩余的行数，最早的一条放不下时只保留它的末尾几行。
    const entries = preview ? [] : [...view.log, ...view.timeline];
    const visible = [];
    for (let i = entries.length - 1; i >= 0 && visible.length < room; i--) {
      const lines = entryRows(entries[i], logColumns);
      visible.unshift(...lines.slice(Math.max(0, lines.length - (room - visible.length))));
    }
    if (visible[0] === '') visible.shift();
    // 正在跑的命令或工具：显示是哪一个、已经跑了多久。超过 20 秒提示可以中断。
    const workingLine = !prompt && view.working
      ? (() => {
          const seconds = Math.floor((Date.now() - view.working.since) / 1000);
          const elapsed = seconds < 60 ? seconds + 's' : Math.floor(seconds / 60) + 'm' + String(seconds % 60).padStart(2, '0') + 's';
          const label = firstLine(stripAnsi(view.working.path || view.working.name));
          const hint = seconds >= 20 ? '  ' + t('ui.working.slow') : '';
          return html`<${Box} paddingX=${1} flexShrink=${0}>
            <${Text} color=${c(petals[tick % 5])}>◆ <//>
            <${Text} wrap="truncate">${t('ui.working.label')} <${Text} color=${c('muted')}>${truncate(label, Math.max(20, columns - 24 - width(hint)))}<//>  <${Text} color=${c('primary')}>${elapsed}<//><${Text} color=${c('muted')}>${hint}<//><//>
          <//>`;
        })()
      : null;
    const spin = view.busy
      ? html`<${Box} paddingX=${1} flexShrink=${0}><${Text} color=${c(petals[tick % 5])}>◆ <//><${Text} color=${c('muted')}>${view.busy}<//><//>`
      : workingLine;
    return html`
      <${Box} flexDirection="column" width=${columns} height=${Math.max(8, rows - 1)}>
        <${Header} columns=${columns} />
        ${view.steps ? html`<${Steps} steps=${view.steps} tick=${tick} />` : null}
        ${topLogo ? html`<${Box} paddingX=${1} paddingTop=${1} flexShrink=${0}><${Logo} size=${logoWidth} running=${running} /><//>` : null}
        <${Box} flexGrow=${1} flexShrink=${1} minHeight=${0} paddingX=${1} overflow="hidden">
          <${Box} flexDirection="column" flexGrow=${1} overflow="hidden" justifyContent="flex-end">
            ${preview ? html`<${PagedPanel} entry=${preview} columns=${columns} room=${room} />`
              : visible.map((row, i) => html`<${LogRow} key=${i} row=${row} />`)}
          <//>
          ${sideLogo ? html`<${Box} paddingLeft=${2} paddingTop=${1} flexShrink=${0}><${Logo} size=${logoWidth} running=${running} /><//>` : null}
        <//>
        ${tickerRow ? html`<${Box} paddingX=${1} flexShrink=${0}><${Ticker} queue=${tickerQueue} pending=${view.ticker} columns=${columns} /><//>` : null}
        ${spin}
        ${prompt ? html`<${Box} paddingX=${1} marginTop=${1} flexDirection="column" flexShrink=${0}>
          ${prompt.type === 'choose' ? html`<${Choose} prompt=${prompt} onDone=${done} columns=${columns} limit=${optionLimit} />` : null}
          ${prompt.type === 'pick' ? html`<${Pick} prompt=${prompt} onDone=${done} columns=${columns} limit=${optionLimit} />` : null}
          ${prompt.type === 'input' ? html`<${Input} prompt=${prompt} onDone=${done} columns=${columns} />` : null}
          ${prompt.type === 'confirm' ? html`<${Confirm} prompt=${prompt} onDone=${done} columns=${columns} />` : null}
        <//>` : null}
        <${Box} justifyContent="space-between" paddingX=${1} borderStyle="single" flexShrink=${0}
          borderBottom=${false} borderLeft=${false} borderRight=${false} borderColor=${c('rule')}>
          <${Text} color=${c('muted')}>${truncate(view.status || view.hint || '', Math.max(10, columns - width(keysFor(prompt)) - 6))}<//>
          <${Text} color=${c('muted')}>${keysFor(prompt)}<//>
        <//>
      <//>`;
  }

  // 全屏界面画在终端的备用屏上，和 vim、less 一样：退出时终端回到运行前的样子，不留下画面。
  const out = io.stdout ?? process.stdout;
  const enterScreen = '\x1b[?1049h\x1b[2J\x1b[H';
  const leaveScreen = '\x1b[2J\x1b[H\x1b[?1049l\x1b[?25h';
  let onScreen = false;
  const enter = () => {
    if (onScreen) return;
    out.write(enterScreen);
    onScreen = true;
  };
  const leave = () => {
    if (!onScreen) return;
    out.write(leaveScreen);
    onScreen = false;
  };
  // 进程意外退出时也要回到原来的屏幕，否则终端会停在空白的备用屏上。
  const restore = () => leave();
  if (!io.stdout) process.once('exit', restore);

  let instance = null;
  const mount = () => {
    enter();
    instance = render(html`<${App} />`, {
      exitOnCtrlC: false,
      patchConsole: !io.stdout,
      ...(io.stdout ? { stdout: io.stdout, stdin: io.stdin } : {}),
    });
  };
  const unmount = () => {
    if (instance) {
      instance.unmount();
      instance = null;
    }
    leave();
  };
  const printTranscript = () => {
    const lines = [];
    for (const entry of [...transcript, ...state.log].slice(-2000)) {
      if (entry.kind === 'panel') {
        lines.push('', entry.title, ...entry.lines.map((line) => '  ' + stripAnsi(line)));
      } else if (entry.kind === 'phase') lines.push('', (entry.skipped ? '✓ ' : '▸ ') + entry.text);
      else lines.push('  ' + stripAnsi(entry.text));
    }
    if (lines.length) out.write(lines.join('\n') + '\n');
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
      // 任务做到一半被中断时，留下这次的记录，方便知道停在了哪一步。
      flushTimeline();
      unmount();
      printTranscript();
      out.write(t('ui.interrupt.exited') + '\n');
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
            else if (value === Symbol.for('aipart.refresh'))
              reject(Object.assign(Error('refresh'), { name: 'RefreshPrompt' }));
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
    numbered: (message, choices) =>
      ask({ type: 'choose', message, choices, numbered: true }),
    pick: (message, choices, { required = true, focusDescription = false } = {}) =>
      ask({ type: 'pick', message, choices, required, focusDescription }),
    input: (message, { optional = false } = {}) =>
      ask({ type: 'input', message, optional }),
    secret: (message) => ask({ type: 'input', message, secret: true }),
    confirm: (message, { paged = false } = {}) =>
      ask({ type: 'confirm', message, initial: false, preview: paged ? state.log.at(-1) : undefined }),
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
      tickerQueue.length = 0;
      update({ steps: { index, total, label, done: Boolean(skipped) } });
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
        tickerQueue.push(body);
        update({ ticker: state.ticker + 1 });
        return;
      }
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
    // 后台任务有了结果时调用：收起正在等待的菜单，让调用方重新画一遍。只对标记了 refreshable 的菜单生效。
    refresh() {
      if (!state.prompt?.refreshable) return false;
      const { resolve } = state.prompt;
      update({ prompt: null });
      resolve(Symbol.for('aipart.refresh'));
      return true;
    },
    refreshableChoose: (message, choices, selected) =>
      ask({ type: 'choose', message, choices, selected, refreshable: true }),
    working(info) {
      update({ working: info ? { ...info, since: Date.now() } : null });
    },
    clearSteps() {
      tickerQueue.length = 0;
      update({ steps: null });
    },
    // 清空画面上的记录，开始新任务或回到控制台时调用。退出时打印的完整记录不受影响。
    clear() {
      flushTimeline();
      transcript.push(...state.log);
      tickerQueue.length = 0;
      update({ log: [], timeline: [], steps: null });
    },
    // 登录这类需要原生终端的步骤：先回到普通屏幕交给它，结束后再回到全屏界面。
    async suspend(task) {
      flushTimeline();
      unmount();
      try {
        return await task();
      } finally {
        mount();
      }
    },
    // 正常退出：清掉全屏画面，终端回到运行前的样子。
    close() {
      flushTimeline();
      unmount();
      if (!io.stdout) process.off('exit', restore);
    },
  };
}
