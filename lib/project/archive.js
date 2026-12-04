import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { change, json, read } from './files.js';
import { t } from '../i18n/index.js';

export const archiveName = '@data/archive';

const stageNames = ['code', 'commit', 'ci'];
// .git 是版本库内部，.aipart 是 aipart 自己的数据：和项目用什么语言、什么框架无关，固定不作为档案依据。
// 依赖、构建产物、虚拟环境这类目录各个生态叫法不同，不在这里列名单，交给项目自己的忽略规则判断。
const internal = new Set(['.git', '.aipart']);
const maxFiles = 2000;

const parts = (item) => item.split(/[\\/]/).filter(Boolean);
const isInternal = (item) => parts(item).some((part) => internal.has(part));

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
        .filter((item) => !isInternal(item)),
    ),
  ];
}

// tr 决定错误提示的语言，回执校验时传入项目语言。
// 这里只检查格式；哪些路径算项目自己的文件，保存时按项目的忽略规则再筛（见 archiveEdits）。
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

function git(root, args, input) {
  const result = spawnSync('git', args, {
    cwd: root,
    input,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  return result.error ? null : result;
}

function inRepository(root) {
  const result = git(root, ['rev-parse', '--is-inside-work-tree']);
  return result?.status === 0 && result.stdout.trim() === 'true';
}

// 项目在版本库里忽略的路径不是项目自己维护的，不当作档案依据。
// 路径本身或它上面任意一层目录被忽略都算，例如忽略了某个依赖目录，它下面的文件也一起排除。
// 已经提交进仓库的文件即使匹配忽略规则也保留。不是 Git 仓库时不做这一步。
export function projectPaths(root, list) {
  if (!list.length || !inRepository(root)) return list;
  const prefixes = new Set();
  for (const item of list) {
    const segments = parts(item);
    for (let i = 1; i <= segments.length; i++) prefixes.add(segments.slice(0, i).join('/'));
  }
  const result = git(root, ['check-ignore', '--stdin', '-z'], [...prefixes].join('\0') + '\0');
  // 退出码 0 表示有路径被忽略，1 表示都没被忽略，其他情况说明没法判断，保留原样。
  if (!result || (result.status !== 0 && result.status !== 1)) return list;
  const ignored = new Set(result.stdout.split('\0').filter(Boolean));
  if (!ignored.size) return list;
  return list.filter((item) => {
    const segments = parts(item);
    for (let i = 1; i <= segments.length; i++)
      if (ignored.has(segments.slice(0, i).join('/'))) return false;
    return true;
  });
}

// 目录里有哪些文件：Git 仓库里只算项目自己的文件（已提交的和没被忽略的新文件），
// 不是仓库时遍历目录，只跳过 .git 和 .aipart。
function directoryFiles(root, name) {
  if (inRepository(root)) {
    const result = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', name]);
    if (result?.status === 0)
      return [...new Set(result.stdout.split('\0').filter(Boolean))]
        .filter((file) => !isInternal(file))
        .sort();
  }
  const files = [];
  const queue = [path.join(root, name)];
  while (queue.length && files.length < maxFiles) {
    const dir = queue.shift();
    const items = fs
      .readdirSync(dir, { withFileTypes: true })
      .sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (internal.has(item.name) || item.isSymbolicLink()) continue;
      const child = path.join(dir, item.name);
      if (item.isDirectory()) queue.push(child);
      else if (item.isFile()) files.push(path.relative(root, child));
    }
  }
  return files;
}

function digest(root, name) {
  const full = path.join(root, name);
  const info = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!info || info.isSymbolicLink()) return null;
  const hash = createHash('sha256');
  if (info.isFile()) return hash.update(fs.readFileSync(full)).digest('hex');
  if (!info.isDirectory()) return null;
  for (const file of directoryFiles(root, name).slice(0, maxFiles)) {
    const child = path.join(root, file);
    if (!fs.lstatSync(child, { throwIfNoEntry: false })?.isFile()) continue;
    hash.update(file.split(path.sep).join('/')).update('\0').update(fs.readFileSync(child)).update('\0');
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
  const files = projectPaths(root, archive.files);
  const checks = archive.checks.map((check) => ({
    ...check,
    files: projectPaths(root, check.files),
  }));
  return [
    change(
      root,
      archiveName,
      json({
        files,
        summary: archive.summary,
        checks,
        hashes: fingerprint(root, files),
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
