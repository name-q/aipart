// 最小 ustar 读写。只写普通文件，固定权限与时间戳，保证同一内容得到同一归档。
// 读取时保留条目类型，由调用方拒绝符号链接、硬链接、设备文件和扩展头。

import { ScaffoldError } from './errors.mjs';

const BLOCK = 512;

function put(buf, str, offset, length) {
  const bytes = Buffer.from(str, 'utf8');
  if (bytes.length > length) throw new Error(`tar 字段超长：${str}`);
  bytes.copy(buf, offset);
}

function octal(value, length) {
  return `${value.toString(8).padStart(length - 1, '0')}\0`;
}

function splitPath(path) {
  if (Buffer.byteLength(path) <= 100) return ['', path];
  for (let i = path.lastIndexOf('/'); i > 0; i = path.lastIndexOf('/', i - 1)) {
    const prefix = path.slice(0, i);
    const name = path.slice(i + 1);
    if (Buffer.byteLength(prefix) <= 155 && Buffer.byteLength(name) <= 100) return [prefix, name];
  }
  throw new ScaffoldError('PATH_TOO_LONG', '路径过长，无法写入归档', [{ location: path, reason: '超过 ustar 路径长度上限' }]);
}

function header(path, size) {
  const h = Buffer.alloc(BLOCK, 0);
  const [prefix, name] = splitPath(path);
  put(h, name, 0, 100);
  put(h, '0000644\0', 100, 8);
  put(h, '0000000\0', 108, 8);
  put(h, '0000000\0', 116, 8);
  put(h, octal(size, 12), 124, 12);
  put(h, octal(0, 12), 136, 12);
  h.fill(0x20, 148, 156);
  h[156] = 0x30; // '0' 普通文件
  put(h, 'ustar\0', 257, 6);
  put(h, '00', 263, 2);
  put(h, prefix, 345, 155);
  let sum = 0;
  for (const b of h) sum += b;
  put(h, `${sum.toString(8).padStart(6, '0')}\0 `, 148, 8);
  return h;
}

/** @param {{ path: string, data: Buffer }[]} entries 已按路径排序 */
export function packTar(entries) {
  const parts = [];
  for (const { path, data } of entries) {
    parts.push(header(path, data.length), data);
    const pad = (BLOCK - (data.length % BLOCK)) % BLOCK;
    if (pad) parts.push(Buffer.alloc(pad));
  }
  parts.push(Buffer.alloc(BLOCK * 2));
  return Buffer.concat(parts);
}

function text(buf, offset, length) {
  const slice = buf.subarray(offset, offset + length);
  const end = slice.indexOf(0);
  return slice.subarray(0, end === -1 ? length : end).toString('utf8');
}

function formatError(offset, reason) {
  return new ScaffoldError('ARCHIVE_UNSUPPORTED', '模板包格式不支持', [{ location: `归档偏移 ${offset}`, reason }]);
}

function readOctal(buf, offset, length, at) {
  const s = text(buf, offset, length).trim();
  if (!/^[0-7]*$/.test(s)) throw formatError(at, 'tar 头数字字段无效');
  return s ? Number.parseInt(s, 8) : 0;
}

/**
 * @returns {{ path: string, type: string, data: Buffer }[]}
 */
export function unpackTar(buf, { maxEntries }) {
  const entries = [];
  let offset = 0;
  while (offset + BLOCK <= buf.length) {
    const h = buf.subarray(offset, offset + BLOCK);
    if (h.every((b) => b === 0)) break;

    let sum = 0;
    for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 0x20 : h[i];
    if (readOctal(h, 148, 8, offset) !== sum) throw formatError(offset, 'tar 头校验和不符');
    if (!text(h, 257, 6).startsWith('ustar')) throw formatError(offset, '不是 ustar 格式');

    const name = text(h, 0, 100);
    const prefix = text(h, 345, 155);
    const size = readOctal(h, 124, 12, offset);
    const type = h[156] === 0 ? '0' : String.fromCharCode(h[156]);
    const start = offset + BLOCK;
    if (start + size > buf.length) throw formatError(offset, '归档内容被截断');

    entries.push({ path: prefix ? `${prefix}/${name}` : name, type, data: buf.subarray(start, start + size) });
    if (entries.length > maxEntries) throw formatError(offset, `条目数超过上限 ${maxEntries}`);
    offset = start + Math.ceil(size / BLOCK) * BLOCK;
  }
  return entries;
}
