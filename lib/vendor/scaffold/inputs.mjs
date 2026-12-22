// 用户输入校验。只报告问题并给出建议，不静默修改用户输入。

import { access, constants, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';

const WINDOWS_RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;
const DIR_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const PACKAGE_RE = /^[a-z0-9][a-z0-9._-]*$/;
const RESERVED_PACKAGE_NAMES = new Set(['node_modules', 'favicon.ico']);
const MAX_DISPLAY_NAME = 64;
const MAX_DIR_NAME = 64;
const MAX_PACKAGE_NAME = 214;

/** @returns {{ value: string } | { error: string }} */
export function validateDisplayName(raw) {
  const value = String(raw ?? '').trim();
  if (!value) return { error: '工程显示名不能为空，请重新填写' };
  if ([...value].length > MAX_DISPLAY_NAME) return { error: `工程显示名不能超过 ${MAX_DISPLAY_NAME} 个字符` };
  if (/[\x00-\x1f\x7f]/.test(value)) return { error: '工程显示名不能包含换行或控制字符' };
  return { value };
}

/** @returns {{ value: string } | { error: string }} */
export function validateDirName(raw) {
  const value = String(raw ?? '');
  if (!value) return { error: '工程目录名不能为空' };
  if (value !== value.trim()) return { error: '工程目录名首尾不能有空白' };
  if (isAbsolute(value) || /^[A-Za-z]:/.test(value)) return { error: '工程目录名不能是绝对路径，只填写单层目录名' };
  if (value.includes('/') || value.includes('\\')) return { error: '工程目录名不能包含目录分隔符，只填写单层目录名' };
  if (value === '.' || value === '..' || value.includes('..')) return { error: '工程目录名不能指向上级或当前目录' };
  if (WINDOWS_RESERVED.test(value)) return { error: `「${value}」是系统保留名，请换一个名称` };
  if (value.length > MAX_DIR_NAME) return { error: `工程目录名不能超过 ${MAX_DIR_NAME} 个字符` };
  if (!DIR_RE.test(value)) {
    return { error: '工程目录名只允许小写英文、数字和短横线，且不能以短横线开头或结尾，例如 inspection-web' };
  }
  return { value };
}

/** 给出一个合法包名建议（仅作提示）。 */
function suggestPackageName(value) {
  const s = value
    .toLowerCase()
    .replace(/^@[^/]*\//, '')
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[._-]+/, '')
    .replace(/-+$/, '');
  return s && PACKAGE_RE.test(s) && !RESERVED_PACKAGE_NAMES.has(s) ? s : null;
}

/** @returns {{ value: string } | { error: string }} */
export function validatePackageName(raw) {
  const value = String(raw ?? '');
  const withSuggestion = (msg) => {
    const suggestion = suggestPackageName(value);
    return { error: suggestion && suggestion !== value ? `${msg}。可用建议：${suggestion}` : msg };
  };
  if (!value) return { error: '包标识不能为空' };
  if (value.startsWith('@')) return withSuggestion('首版只支持无作用域的包名，不能以 @ 开头');
  if (value.length > MAX_PACKAGE_NAME) return { error: `包标识不能超过 ${MAX_PACKAGE_NAME} 个字符` };
  if (RESERVED_PACKAGE_NAMES.has(value)) return { error: `「${value}」是保留包名` };
  if (/[A-Z]/.test(value)) return withSuggestion('包标识只能使用小写字母');
  const bad = [...new Set(value.match(/[^a-z0-9._-]/g) ?? [])];
  if (bad.length) return withSuggestion(`包标识包含不允许的字符：${bad.map((c) => (c === ' ' ? '空格' : c)).join(' ')}`);
  if (!PACKAGE_RE.test(value)) return withSuggestion('包标识不能以 . 、_ 或 - 开头');
  return { value };
}

/**
 * 包标识联动：用户未手动编辑过包标识时，跟随目录名。
 * @param {{ dirName: string, packageName: string, packageEdited: boolean }} state
 */
export function syncPackageName(state) {
  return state.packageEdited ? state.packageName : state.dirName;
}

/**
 * 检查目标父目录：存在、是目录、可写。
 * @returns {Promise<{ value: string } | { error: string }>}
 */
export async function validateParentDir(raw, cwd = process.cwd()) {
  const value = resolve(cwd, String(raw ?? '') || '.');
  let info;
  try {
    info = await stat(value);
  } catch {
    return { error: `目标父目录不存在：${value}` };
  }
  if (!info.isDirectory()) return { error: `目标父目录不是目录：${value}` };
  try {
    await access(value, constants.W_OK);
  } catch {
    return { error: `没有目标父目录的写入权限：${value}` };
  }
  return { value };
}

/**
 * 检查目标目录状态。
 * - absent：不存在，可以生成
 * - empty：已存在的空目录，需要用户明确确认
 * - nonEmpty / notDir / caseConflict：停止
 * @returns {Promise<{ state: 'absent' | 'empty' | 'nonEmpty' | 'notDir' | 'caseConflict', path: string, detail?: string }>}
 */
export async function inspectTarget(parentDir, dirName) {
  const path = join(parentDir, dirName);
  const siblings = await readdir(parentDir);
  const conflict = siblings.find((name) => name !== dirName && name.toLowerCase() === dirName.toLowerCase());
  if (conflict) return { state: 'caseConflict', path, detail: join(parentDir, conflict) };

  let info;
  try {
    info = await stat(path);
  } catch {
    return { state: 'absent', path };
  }
  if (!info.isDirectory()) return { state: 'notDir', path };
  const entries = await readdir(path);
  if (entries.length === 0) return { state: 'empty', path };
  return { state: 'nonEmpty', path, detail: `已有 ${entries.length} 个条目，例如 ${entries.slice(0, 3).join('、')}` };
}

/** 目标状态对应的提示；返回 null 表示可以继续。 */
export function targetProblem(target) {
  switch (target.state) {
    case 'nonEmpty':
      return `目标目录已存在且非空：${target.path}（${target.detail}）。不会合并或覆盖，请换一个目录名或位置`;
    case 'notDir':
      return `目标位置已存在同名文件：${target.path}`;
    case 'caseConflict':
      return `目标父目录中已有仅大小写不同的目录：${target.detail}`;
    default:
      return null;
  }
}
