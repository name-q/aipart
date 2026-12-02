// 仅重建 demo 素材时需要 macOS sips；组件运行时不依赖图片解码器。
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';

const temp = mkdtempSync(join(tmpdir(), 'aipart-logo-demo-'));
try {
  const bmp = join(temp, 'logo.bmp');
  execFileSync('sips', ['-s', 'format', 'bmp', '-z', '192', '192',
    new URL('../../logo.png', import.meta.url).pathname, '--out', bmp], { stdio: 'ignore' });
  const data = readFileSync(bmp);
  const offset = data.readUInt32LE(10);
  const width = data.readInt32LE(18);
  const height = Math.abs(data.readInt32LE(22));
  const bottomUp = data.readInt32LE(22) > 0;
  const bytes = data.readUInt16LE(28) / 8;
  if (![3, 4].includes(bytes)) throw new Error('需要 24/32 位 BMP');
  const stride = (width * bytes + 3) & ~3;
  const rgb = Buffer.alloc(width * height * 3);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const from = offset + (bottomUp ? height - 1 - y : y) * stride + x * bytes;
      const to = (y * width + x) * 3;
      rgb[to] = data[from + 2];
      rgb[to + 1] = data[from + 1];
      rgb[to + 2] = data[from];
    }
  }
  writeFileSync(new URL('./asset.js', import.meta.url),
    '// 从根目录 logo.png 生成；node demo/terminal-logo/build-asset.js 可重建。\n' +
    `export const size = ${width};\nexport const pixels = '${deflateSync(rgb).toString('base64')}';\n`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
