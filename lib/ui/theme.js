import { t } from '../i18n/index.js';

// 品牌色取自 logo.png 的五层花瓣，从米白到余烬。
export const brand = {
  cream: { hex: '#f8e8c0', ansi256: 223, ansi16: 'yellow' },
  amber: { hex: '#fcc054', ansi256: 221, ansi16: 'yellow' },
  orange: { hex: '#fc9c24', ansi256: 214, ansi16: 'yellow' },
  deep: { hex: '#fc780c', ansi256: 208, ansi16: 'redBright' },
  ember: { hex: '#fc6c00', ansi256: 202, ansi16: 'redBright' },
};
export const petals = ['cream', 'amber', 'orange', 'deep', 'ember'];

const semantic = {
  ok: { hex: '#7ccf8a', ansi256: 114, ansi16: 'green' },
  warn: { hex: '#f2c14e', ansi256: 221, ansi16: 'yellow' },
  err: { hex: '#ff7a6b', ansi256: 203, ansi16: 'red' },
  info: { hex: '#8fb8ff', ansi256: 111, ansi16: 'blue' },
  // 次要文字用 logo 最浅的米白，不用灰色。
  muted: { hex: '#f8e8c0', ansi256: 223, ansi16: 'yellow' },
};

const ansi16 = {
  red: 31,
  green: 32,
  yellow: 33,
  blue: 34,
  redBright: 91,
};

export function colorLevel(env = process.env, stream = process.stdout) {
  if ('NO_COLOR' in env || env.AIPART_COLOR === '0') return 0;
  if (env.FORCE_COLOR === '0') return 0;
  if (!stream?.isTTY && env.FORCE_COLOR === undefined) return 0;
  if (/^(truecolor|24bit)$/i.test(env.COLORTERM ?? '')) return 3;
  if (/256/.test(env.TERM ?? '')) return 2;
  if (env.TERM === 'dumb') return 0;
  return 1;
}

function code(spec, level, background = false) {
  if (level === 3) {
    const [r, g, b] = spec.hex
      .slice(1)
      .match(/../g)
      .map((part) => parseInt(part, 16));
    return (background ? '48;2;' : '38;2;') + r + ';' + g + ';' + b;
  }
  if (level === 2) return (background ? '48;5;' : '38;5;') + spec.ansi256;
  const base = ansi16[spec.ansi16];
  return String(background ? base + 10 : base);
}

export function createTheme(level = colorLevel()) {
  const paint = (spec, text, background) =>
    level === 0
      ? text
      : '\x1b[' + code(spec, level, background) + 'm' + text + '\x1b[0m';
  const colors = { ...brand, ...semantic };
  const fg = Object.fromEntries(
    Object.entries(colors).map(([name, spec]) => [
      name,
      (text) => paint(spec, text),
    ]),
  );
  return {
    level,
    ...fg,
    bold: (text) => (level === 0 ? text : '\x1b[1m' + text + '\x1b[22m'),
    wordmark(text = 'aipart') {
      if (level === 0) return text;
      return [...text]
        .map((char, index) =>
          fg[petals[Math.min(index, petals.length - 1)]](char),
        )
        .join('');
    },
    petal(index, total) {
      const at =
        total <= 1 ? 0 : Math.round((index / (total - 1)) * (petals.length - 1));
      return fg[petals[at]];
    },
    chip(level_) {
      if (level === 0)
        return level_ === 'error'
          ? '[' + t('ui.chip.error') + ']'
          : level_ === 'warn'
            ? '[' + t('ui.chip.warn') + ']'
            : '[—]';
      if (level_ === 'error') return paint(brand.ember, ' ' + t('ui.chip.error') + ' ', true);
      if (level_ === 'warn') return paint(brand.amber, ' ' + t('ui.chip.warn') + ' ', true);
      return fg.muted(t('ui.chip.off'));
    },
    cell(top, bottom) {
      const t = top && brand[top];
      const b = bottom && brand[bottom];
      if (!t && !b) return ' ';
      if (level === 0) return t || b ? '█' : ' ';
      if (t && !b) return paint(t, '▀');
      if (!t && b) return paint(b, '▄');
      return '\x1b[' + code(t, level) + ';' + code(b, level, true) + 'm▀\x1b[0m';
    },
  };
}
