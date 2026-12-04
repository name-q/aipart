// 运行测试：给整次测试一个临时的 aipart 个人目录，跑完删掉。
// 测试里新建的临时项目、登录密钥、回执都写到这里，不碰开发者自己的 ~/.aipart。
// 单个测试自己设置了 AIPART_HOME 的，照它自己的来。
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-test-home-'));
const files = fs
  .readdirSync(path.join(root, 'test'))
  .filter((name) => name.endsWith('.test.js'))
  .sort()
  .map((name) => path.join('test', name));

let status = 1;
try {
  const result = spawnSync(process.execPath, ['--test', ...files, ...process.argv.slice(2)], {
    cwd: root,
    stdio: 'inherit',
    env: { ...process.env, AIPART_HOME: home },
  });
  status = result.status ?? 1;
} finally {
  fs.rmSync(home, { recursive: true, force: true });
}
process.exit(status);
