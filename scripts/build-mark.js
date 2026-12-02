// 从 logo.png 生成终端用的像素标志：缩放到 32 列，量化成五种品牌色。
// 依赖 macOS 自带的 sips；生成结果提交进仓库，运行时不解码图片。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'logo.png');
const output = path.join(root, 'lib/assets/mark.js');
const size = 32;
const palette = {
  c: [0xf8, 0xe8, 0xc0],
  a: [0xfc, 0xc0, 0x54],
  o: [0xfc, 0x9c, 0x24],
  d: [0xfc, 0x78, 0x0c],
  e: [0xfc, 0x6c, 0x00],
};

const temp = path.join(os.tmpdir(), 'aipart-mark-' + process.pid + '.bmp');
execFileSync('sips', [
  '-s',
  'format',
  'bmp',
  '-z',
  String(size),
  String(size),
  source,
  '--out',
  temp,
]);
const data = fs.readFileSync(temp);
fs.rmSync(temp, { force: true });
const offset = data.readUInt32LE(10);
const width = data.readInt32LE(18);
const rawHeight = data.readInt32LE(22);
const bytes = data.readUInt16LE(28) / 8;
const height = Math.abs(rawHeight);
const stride = (width * bytes + 3) & ~3;

const rows = [];
for (let y = 0; y < height; y++) {
  const line = rawHeight < 0 ? y : height - 1 - y;
  let row = '';
  for (let x = 0; x < width; x++) {
    const i = offset + line * stride + x * bytes;
    const rgb = [data[i + 2], data[i + 1], data[i]];
    if (rgb[0] > 240 && rgb[1] > 236 && rgb[2] > 222) {
      row += '.';
      continue;
    }
    let best = 'c';
    let distance = Infinity;
    for (const [key, value] of Object.entries(palette)) {
      const d = value.reduce((sum, v, k) => sum + (v - rgb[k]) ** 2, 0);
      if (d < distance) [best, distance] = [key, d];
    }
    row += best;
  }
  rows.push(row);
}
while (rows.length && /^\.+$/.test(rows[0])) rows.shift();
while (rows.length && /^\.+$/.test(rows.at(-1))) rows.pop();
if (rows.length % 2) rows.push('.'.repeat(width));

fs.writeFileSync(
  output,
  '// 由 scripts/build-mark.js 从 logo.png 生成，不要手改。\n' +
    '// c 米白 · a 琥珀 · o 橙 · d 深橙 · e 余烬 · . 透明\n' +
    'export const mark = ' +
    JSON.stringify(rows, null, 2) +
    ';\n',
);
console.log('写入 ' + path.relative(root, output) + '，' + rows.length + ' 行');
