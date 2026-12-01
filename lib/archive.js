import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { change, json, read } from './files.js';

export const archiveName = '@data/archive';

const stageNames = ['code', 'commit', 'ci'];
const blocked = new Set(['.git', '.aipart']);

function fileList(value, name) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200)
    throw Error('档案的 ' + name + ' 应为路径数组');
  return value.map((item) => {
    if (
      typeof item !== 'string' ||
      !item ||
      path.isAbsolute(item) ||
      path.normalize(item).startsWith('..') ||
      item.split(/[\\/]/).some((part) => blocked.has(part))
    )
      throw Error('档案的 ' + name + ' 有无效路径');
    return item;
  });
}

export function normalizeArchive(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error('档案必须是对象');
  const summary =
    typeof value.summary === 'string'
      ? value.summary.trim().slice(0, 4000)
      : '';
  if (!summary) throw Error('档案缺少分析总结');
  const commit = typeof value.commit === 'string' ? value.commit.trim() : '';
  if (commit && !/^[0-9a-f]{4,64}$/i.test(commit))
    throw Error('档案的提交哈希无效');
  const checks = Array.isArray(value.checks)
    ? value.checks.slice(0, 50).map((item) => {
        if (!item || typeof item.tool !== 'string' || !item.tool.trim())
          throw Error('档案的检查项缺少工具名');
        return {
          tool: item.tool.trim().slice(0, 80),
          stages: Array.isArray(item.stages)
            ? item.stages.filter((stage) => stageNames.includes(stage))
            : [],
          files: fileList(item.files, '检查项文件'),
        };
      })
    : [];
  return {
    commit,
    files: fileList(value.files, 'files'),
    summary,
    checks,
    at: new Date().toISOString(),
  };
}

export function readArchive(root) {
  const raw = read(root, archiveName);
  if (!raw) return null;
  const value = JSON.parse(raw);
  return { ...value, files: value.files ?? [], checks: value.checks ?? [] };
}

export function archiveEdits(root, archive) {
  return [
    change(
      root,
      archiveName,
      json({ ...archive, at: archive.at ?? new Date().toISOString() }),
    ),
  ];
}

function git(root, args) {
  return execFileSync('git', args, {
    cwd: root,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  });
}

export function archiveState(root, archive) {
  if (!archive) return { state: 'missing', changed: [] };
  if (!archive.commit || !archive.files.length)
    return { state: 'fresh', changed: [] };
  try {
    git(root, ['rev-parse', '--verify', archive.commit + '^{commit}']);
    const changed = git(root, [
      'diff',
      '--name-only',
      archive.commit,
      '--',
      ...archive.files,
    ])
      .split('\n')
      .filter(Boolean);
    return {
      state: changed.length ? 'stale' : 'fresh',
      changed,
    };
  } catch {
    return { state: 'unchecked', changed: [] };
  }
}
