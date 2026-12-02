import fs from 'node:fs';

// 版本号只在 package.json 维护一处。
export const version = JSON.parse(
  fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'),
).version;
