// 按档案声明做结构化替换。只改声明的位置，其余内容保持字节一致。
// 不做全文替换：同名的普通文字、二进制文件、第三方依赖名都不会被改动。

import { ScaffoldError } from './errors.mjs';

function fail(file, reason) {
  return new ScaffoldError('REPLACE_FAILED', '模板替换位置与档案不符', [{ location: file, reason }]);
}

function decodePointer(pointer) {
  return pointer
    .slice(1)
    .split('/')
    .map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function escapeHtml(value) {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function escapeMarkdown(value) {
  return value.replace(/[\\`*_[\]<>#|~]/g, '\\$&');
}

/** JSON：按 pointer 替换一个已存在的字符串字段，保持 2 空格缩进与结尾换行。 */
function replaceJson(file, text, pointer, value) {
  let doc;
  try {
    doc = JSON.parse(text);
  } catch {
    throw fail(file, '不是有效的 JSON');
  }
  if (`${JSON.stringify(doc, null, 2)}\n` !== text) throw fail(file, 'JSON 不是标准格式（2 空格缩进、结尾换行），无法保证只改声明位置');
  const keys = decodePointer(pointer);
  let node = doc;
  for (const key of keys.slice(0, -1)) {
    node = node?.[key];
    if (!node || typeof node !== 'object') throw fail(`${file}#${pointer}`, '声明的位置不存在');
  }
  const last = keys[keys.length - 1];
  if (typeof node[last] !== 'string') throw fail(`${file}#${pointer}`, '声明的位置不是字符串字段');
  const before = node[last];
  node[last] = value;
  return { text: `${JSON.stringify(doc, null, 2)}\n`, before, location: `${file}#${pointer}` };
}

/** HTML：替换唯一的 <title> 内容。 */
function replaceHtmlTitle(file, text, value) {
  const matches = [...text.matchAll(/<title>([^<]*)<\/title>/g)];
  if (matches.length !== 1) throw fail(file, `需要恰好一个 <title>，实际 ${matches.length} 个`);
  const m = matches[0];
  const start = m.index + '<title>'.length;
  return {
    text: `${text.slice(0, start)}${escapeHtml(value)}${text.slice(start + m[1].length)}`,
    before: m[1],
    location: `${file} <title>`,
  };
}

/** Markdown：替换第一行一级标题。正文中的同名文字不受影响。 */
function replaceMarkdownHeading(file, text, value) {
  const end = text.indexOf('\n');
  const first = end === -1 ? text : text.slice(0, end);
  if (!first.startsWith('# ')) throw fail(file, '第一行不是一级标题');
  return {
    text: `# ${escapeMarkdown(value)}${end === -1 ? '' : text.slice(end)}`,
    before: first.slice(2),
    location: `${file} 第 1 行标题`,
  };
}

/**
 * 计算替换结果。
 * @param {{ path: string, data: Buffer }[]} files
 * @param {object[]} replacements 档案中的 replacements
 * @param {Record<string, string>} params
 * @returns {{ files: { path: string, data: Buffer }[], changes: { file: string, location: string, before: string, after: string }[] }}
 */
export function applyReplacements(files, replacements, params) {
  const byPath = new Map(files.map((f) => [f.path, f.data]));
  const texts = new Map();
  const changes = [];

  for (const r of replacements) {
    if (!byPath.has(r.file)) throw fail(r.file, '声明的文件不存在');
    const current = texts.get(r.file) ?? byPath.get(r.file).toString('utf8');
    const value = params[r.param];
    let result;
    if (r.kind === 'json') result = replaceJson(r.file, current, r.pointer, value);
    else if (r.kind === 'html-title') result = replaceHtmlTitle(r.file, current, value);
    else if (r.kind === 'markdown-heading') result = replaceMarkdownHeading(r.file, current, value);
    else throw fail(r.file, `不支持的替换方式 ${r.kind}`);
    texts.set(r.file, result.text);
    changes.push({ file: r.file, location: result.location, before: result.before, after: value });
  }

  return {
    files: files.map((f) => (texts.has(f.path) ? { path: f.path, data: Buffer.from(texts.get(f.path), 'utf8') } : f)),
    changes,
  };
}
