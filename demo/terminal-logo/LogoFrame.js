import { createElement as h } from 'react';
import { Box, Text } from 'ink';

const quadrants = [' ', '▘', '▝', '▀', '▖', '▌', '▞', '▛', '▗', '▚', '▐', '▜', '▄', '▙', '▟', '█'];

// 每字符四个子格：斜线的水平精度翻倍，只绘制实色前景，不铺背景色。
export function LogoFrame({ pixels, color = true }) {
  const rows = [];
  for (let y = 0; y < pixels.length; y += 2) {
    const runs = [];
    for (let x = 0; x < pixels[y].length; x += 2) {
      const cells = [pixels[y][x], pixels[y][x + 1],
        pixels[y + 1]?.[x], pixels[y + 1]?.[x + 1]];
      const mask = cells.reduce((bits, pixel, index) => bits | (pixel ? 1 << index : 0), 0);
      const glyph = quadrants[mask];
      const filled = cells.filter(Boolean).map((hex) => hex.slice(1).match(/../g).map((v) => parseInt(v, 16)));
      const fg = color && filled.length ? '#' + [0, 1, 2].map((i) =>
        Math.round(filled.reduce((sum, rgb) => sum + rgb[i], 0) / filled.length)
          .toString(16).padStart(2, '0')).join('') : undefined;
      const last = runs.at(-1);
      if (last && last.fg === fg) last.text += glyph;
      else runs.push({ fg, text: glyph });
    }
    rows.push(h(Text, { key: y, wrap: 'truncate' }, runs.map((run, i) =>
      h(Text, { key: i, color: run.fg }, run.text))));
  }
  return h(Box, { flexDirection: 'column', flexShrink: 0 }, rows);
}
