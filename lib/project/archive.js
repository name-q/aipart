import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { change, json, read } from './files.js';
import { t } from '../i18n/index.js';

export const archiveName = '@data/archive';

const stageNames = ['code', 'commit', 'ci'];
// .git 是版本库内部，.aipart 是 aipart 自己的数据，和项目用什么语言、什么框架无关。
// 依赖、构建产物、虚拟环境这类目录各个生态叫法不同，不列名单，交给项目自己的忽略规则判断。
const internal = new Set(['.git', '.aipart']);
// 基础文件只是少量配置，列得太多说明把业务代码也算进来了。
const maxBaseFiles = 60;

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
// 这里只检查格式；路径是否真的是项目的基础文件，保存时用代码再验（见 baseFiles）。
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

// 被项目忽略的路径不是项目自己维护的。路径本身或它上面任意一层目录被忽略都算；
// 已经提交进仓库的文件即使匹配忽略规则也保留。不是 Git 仓库时不做这一步。
function ignoredPaths(root, list) {
  if (!list.length || !inRepository(root)) return new Set();
  const prefixes = new Set();
  for (const item of list) {
    const segments = parts(item);
    for (let i = 1; i <= segments.length; i++) prefixes.add(segments.slice(0, i).join('/'));
  }
  const result = git(root, ['check-ignore', '--stdin', '-z'], [...prefixes].join('\0') + '\0');
  // 退出码 0 表示有路径被忽略，1 表示都没被忽略，其他情况没法判断，当作都没被忽略。
  if (!result || (result.status !== 0 && result.status !== 1)) return new Set();
  const ignored = new Set(result.stdout.split('\0').filter(Boolean));
  return new Set(
    list.filter((item) => {
      const segments = parts(item);
      for (let i = 1; i <= segments.length; i++)
        if (ignored.has(segments.slice(0, i).join('/'))) return true;
      return false;
    }),
  );
}

// AI 列出的基础文件，用代码逐个验证：必须存在、是普通文件（不是目录、不是链接）、
// 是项目自己维护的（没有被忽略）。不符合的去掉，并说明原因，供界面提示和下次让 AI 修正。
export function baseFiles(root, list) {
  const ignored = ignoredPaths(root, list);
  const kept = [];
  const dropped = [];
  for (const item of list) {
    const info = fs.lstatSync(path.join(root, item), { throwIfNoEntry: false });
    const reason = !info
      ? 'missing'
      : info.isSymbolicLink()
        ? 'link'
        : info.isDirectory()
          ? 'directory'
          : !info.isFile()
            ? 'notFile'
            : ignored.has(item)
              ? 'ignored'
              : kept.length >= maxBaseFiles
                ? 'tooMany'
                : null;
    if (reason) dropped.push({ path: item, reason });
    else kept.push(item);
  }
  return { kept, dropped };
}

function digest(root, name) {
  const full = path.join(root, name);
  const info = fs.lstatSync(full, { throwIfNoEntry: false });
  if (!info || !info.isFile()) return null;
  return createHash('sha256').update(fs.readFileSync(full)).digest('hex');
}

export function fingerprint(root, files) {
  return Object.fromEntries(files.map((name) => [name, digest(root, name)]));
}

// 档案保存时项目所在的提交，复核改动时用来取出改了什么。不是 Git 仓库时为空。
function head(root) {
  if (!inRepository(root)) return '';
  const result = git(root, ['rev-parse', '--verify', '-q', 'HEAD']);
  return result?.status === 0 ? result.stdout.trim() : '';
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
    dropped: value.dropped ?? [],
    base: value.base ?? '',
    // 旧版档案把目录和业务代码也算进来了，没有经过基础文件的验证，需要让 AI 重新列一次。
    legacy: !Object.hasOwn(value, 'dropped'),
  };
}

// 档案里只保存验证过的基础文件和它们的指纹。检查项登记的配置文件也并入基础文件，
// 因为它们决定了检查怎么跑。
export function archiveEdits(root, archive) {
  const listed = [
    ...new Set([...archive.files, ...archive.checks.flatMap((check) => check.files)]),
  ];
  const { kept, dropped } = baseFiles(root, listed);
  const keep = new Set(kept);
  const checks = archive.checks.map((check) => ({
    ...check,
    files: check.files.filter((file) => keep.has(file)),
  }));
  return [
    change(
      root,
      archiveName,
      json({
        files: kept,
        summary: archive.summary,
        checks,
        hashes: fingerprint(root, kept),
        dropped,
        base: head(root),
        at: new Date().toISOString(),
      }),
    ),
  ];
}

// 只更新指纹，不改分析结论。两种情况：AI 复核后确认改动不影响检查方案（更新全部）；
// AI 在任务里自己改了基础文件（只更新它改的那几个，用户之前的改动照样留给复核）。
export function refreshEdits(root, archive, only) {
  const all = !only;
  const hashes = all
    ? fingerprint(root, archive.files)
    : { ...archive.hashes, ...fingerprint(root, only.filter((file) => archive.files.includes(file))) };
  return [
    change(
      root,
      archiveName,
      json({
        files: archive.files,
        summary: archive.summary,
        checks: archive.checks,
        hashes,
        dropped: archive.dropped ?? [],
        base: all ? head(root) : archive.base,
        at: archive.at,
        ...(all ? { reviewedAt: new Date().toISOString() } : archive.reviewedAt ? { reviewedAt: archive.reviewedAt } : {}),
      }),
    ),
  ];
}

// 基础文件从档案保存到现在改了什么，交给 AI 复核。用 Git 取改动，不保存文件副本；
// 不是仓库或者找不到当时的提交时返回空字符串，AI 直接读文件判断。
export function baseDiff(root, archive, changed, limit = 12000) {
  if (!changed.length || !archive?.base || !inRepository(root)) return '';
  if (git(root, ['cat-file', '-e', archive.base + '^{commit}'])?.status !== 0) return '';
  const diff = git(root, ['diff', '--no-color', '--no-ext-diff', archive.base, '--', ...changed]);
  let text = diff?.status === 0 ? diff.stdout : '';
  // 还没纳入版本库的新文件 git diff 看不到，按新增文件的格式附上内容。
  const tracked = new Set(
    (git(root, ['ls-files', '-z', '--', ...changed])?.stdout ?? '').split('\0').filter(Boolean),
  );
  for (const file of changed) {
    if (tracked.has(file)) continue;
    const full = path.join(root, file);
    if (!fs.lstatSync(full, { throwIfNoEntry: false })?.isFile()) continue;
    const body = fs.readFileSync(full, 'utf8').slice(0, 4000);
    text += '--- /dev/null\n+++ b/' + file + '\n' + body.split('\n').map((line) => '+' + line).join('\n') + '\n';
  }
  return text.length > limit ? text.slice(0, limit) + '\n…' : text;
}

// changed：基础文件里内容变了、被删了或新出现的文件。只说明文件变了，
// 是否影响检查方案要等 AI 复核（见 task 里的 review 步骤）。
export function archiveState(root, archive) {
  if (!archive) return { state: 'missing', changed: [] };
  if (archive.legacy) return { state: 'outdated', changed: [] };
  const current = fingerprint(root, archive.files);
  const changed = archive.files.filter(
    (name) => (archive.hashes[name] ?? null) !== current[name],
  );
  return { state: changed.length ? 'changed' : 'fresh', changed };
}
