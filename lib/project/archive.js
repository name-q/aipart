import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { change, json, read } from './files.js';
import { t } from '../i18n/index.js';

export const archiveName = '@data/archive';

const stageNames = ['code', 'commit', 'ci'];
const blocked = new Set(['.git', '.aipart', 'node_modules']);
const maxFiles = 2000;

function fileList(value, name, tr) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 200)
    throw Error(tr('project.archive.pathList', { name }));
  return [
    ...new Set(
      value
        .map((item) => {
          if (
            typeof item !== 'string' ||
            !item.trim() ||
            path.isAbsolute(item) ||
            path.normalize(item).startsWith('..')
          )
            throw Error(tr('project.archive.invalidPath', { name }));
          return path.normalize(item.trim()).replace(/[\\/]+$/, '');
        })
        // node_modules、.git、.aipart 不作为档案依据：随安装和提交变化，算指纹也慢。
        // AI 列进来时直接跳过，不因为这个退回整份回执。
        .filter((item) => !item.split(/[\\/]/).some((part) => blocked.has(part))),
    ),
  ];
}

// tr 决定错误提示的语言，回执校验时传入项目语言。
export function normalizeArchive(value, tr = t) {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error(tr('project.archive.notObject'));
  const summary =
    typeof value.summary === 'string'
      ? value.summary.trim().slice(0, 4000)
      : '';
  if (!summary) throw Error(tr('project.archive.noSummary'));
  const checks = Array.isArray(value.checks)
    ? value.checks.slice(0, 50).map((item) => {
        if (!item || typeof item.tool !== 'string' || !item.tool.trim())
          throw Error(tr('project.archive.noTool'));
        return {
          tool: item.tool.trim().slice(0, 80),
          stages: Array.isArray(item.stages)
            ? item.stages.filter((stage) => stageNames.includes(stage))
            : [],
          files: fileList(item.files, tr('project.archive.checkFiles'), tr),
        };
      })
    : [];
  return { files: fileList(value.files, 'files', tr), summary, checks };
}

function digest(root, name) {
  const full = path.join(root, name);
  const info = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!info || info.isSymbolicLink()) return null;
  const hash = createHash('sha256');
  if (info.isFile()) return hash.update(fs.readFileSync(full)).digest('hex');
  if (!info.isDirectory()) return null;
  const queue = [full];
  let count = 0;
  while (queue.length) {
    const dir = queue.shift();
    const items = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (blocked.has(item.name) || item.isSymbolicLink()) continue;
      const child = path.join(dir, item.name);
      if (item.isDirectory()) queue.push(child);
      else if (item.isFile() && ++count <= maxFiles)
        hash
          .update(path.relative(root, child))
          .update('\0')
          .update(fs.readFileSync(child))
          .update('\0');
    }
  }
  return hash.digest('hex');
}

export function fingerprint(root, files) {
  return Object.fromEntries(files.map((name) => [name, digest(root, name)]));
}

export function readArchive(root) {
  const raw = read(root, archiveName);
  if (!raw) return null;
  const value = JSON.parse(raw);
  return {
    ...value,
    files: value.files ?? [],
    checks: value.checks ?? [],
    hashes: value.hashes ?? {},
  };
}

export function archiveEdits(root, archive) {
  return [
    change(
      root,
      archiveName,
      json({
        files: archive.files,
        summary: archive.summary,
        checks: archive.checks,
        hashes: fingerprint(root, archive.files),
        at: new Date().toISOString(),
      }),
    ),
  ];
}

export function archiveState(root, archive) {
  if (!archive) return { state: 'missing', changed: [] };
  const current = fingerprint(root, archive.files);
  const changed = archive.files.filter(
    (name) => (archive.hashes[name] ?? null) !== current[name],
  );
  return { state: changed.length ? 'stale' : 'fresh', changed };
}
