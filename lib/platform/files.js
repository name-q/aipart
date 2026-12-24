// Platform 连接的本机文件：连接设置、会话摘要、项目关联。
// 都放在个人目录 ~/.aipart/platform（可用 AIPART_HOME 调整），不写进业务项目。
// 设备授权令牌只进系统安全存储；桥接交接使用独立的本机随机值。
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const platformHome = () =>
  path.join(process.env.AIPART_HOME || path.join(homedir(), '.aipart'), 'platform');

const file = (name) => path.join(platformHome(), name);

export function readJson(name) {
  try {
    return JSON.parse(fs.readFileSync(file(name), 'utf8'));
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    // 文件损坏按不存在处理，下次写入时覆盖
    if (error instanceof SyntaxError) return null;
    throw error;
  }
}

// 先写临时文件再改名，中途退出不会留下半个文件。
export function writeJson(name, data) {
  const dir = platformHome();
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = file(name);
  const temp = target + '.' + process.pid + '.' + randomBytes(4).toString('hex');
  try {
    fs.writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    fs.renameSync(temp, target);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function removeJson(name) {
  fs.rmSync(file(name), { force: true });
}
