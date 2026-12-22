import { createHash } from 'node:crypto';

export function sha256(data) {
  return createHash('sha256').update(data).digest('hex');
}

/** 键排序后的 JSON，用于计算稳定摘要。 */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value);
}

/** 内容摘要：只由文件路径与各文件摘要决定，与压缩实现无关。 */
export function contentDigest(fileList) {
  return sha256(canonicalJson(fileList.map(({ path, sha256: digest }) => ({ path, sha256: digest }))));
}
