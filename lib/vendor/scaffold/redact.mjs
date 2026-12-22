// 输出脱敏：失败原因只保留末尾若干行，替换本机路径与疑似凭据。

import { homedir } from 'node:os';

const SECRET_PATTERNS = [
  /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/@'"]+@/gi, // 连接串内嵌口令
  /\bnpm_[A-Za-z0-9]{36}\b/g,
  /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  /\bglpat-[A-Za-z0-9_-]{20,}\b/g,
  /(_authToken|_auth|_password|token|password)(\s*[=:]\s*)\S+/gi,
];

// 终端颜色控制符
const ANSI = new RegExp(`${String.fromCharCode(27)}\\[[0-9;?]*[ -/]*[@-~]`, 'g');

/**
 * @param {string} text
 * @param {{ paths?: [string, string][], maxLines?: number }} [options] paths: [本机路径, 替换文字]
 */
export function redact(text, { paths = [], maxLines = 20 } = {}) {
  let out = text.replace(ANSI, '');
  for (const [from, to] of [...paths].sort((a, b) => b[0].length - a[0].length)) {
    if (from) out = out.split(from).join(to);
  }
  const home = homedir();
  if (home && home !== '/') out = out.split(home).join('~');
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (m, key, sep) => (key && sep !== undefined ? `${key}${sep}***` : '***'));
  }
  const lines = out.split('\n').map((l) => l.trimEnd()).filter(Boolean);
  return lines.slice(-maxLines).join('\n');
}
