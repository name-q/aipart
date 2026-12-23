// 在存量工程落地市场规则（首批：文件规模检查 aipart.file-size-check）。
// - 先只读分析，再生成预览；用户确认后复查指纹，只写确认范围内的文件，并保留本次修改日志。
// - 只写作用目录内的文件，不改仓库根配置或 CI；无法安全接入时停在预览并列出缺口。
// - 版本锁记录市场身份、修订、摘要、检查器版本、作用范围与项目覆盖；撤销时只还原本次写入且未被再改的文件。
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readJson, writeJson } from './files.js';
import { CHECKER, checkWorkspace, runSamples } from '../vendor/file-size-check.mjs';

export const LOCK_FILE = 'aipart.lock.json';
export const LOCK_SCHEMA = 'aipart.market-lock/v1';
export const CHECKER_PATH = 'tools/aipart/file-size-check.mjs';
export const SCRIPT_NAME = 'check:file-size';

const vendoredChecker = fileURLToPath(new URL('../vendor/file-size-check.mjs', import.meta.url));
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const fileSha = (abs) => (fs.existsSync(abs) ? sha256(fs.readFileSync(abs)) : null);

function git(cwd, args) {
  try {
    return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

// ─── 只读分析 ─────────────────────────────────────

// 作用目录的现状：提交、未提交与未跟踪文件、现有检查入口、可用基准与工具链。不写任何文件。
export function analyze(workspace, dir) {
  const abs = dir ? path.join(workspace, ...dir.split('/')) : workspace;
  const repo = git(abs, ['rev-parse', '--show-toplevel']);
  const head = repo ? git(abs, ['rev-parse', 'HEAD']) : null;
  const status = repo ? (git(abs, ['status', '--porcelain', '--', '.']) ?? '') : '';
  const lines = status.split('\n').filter(Boolean);
  const pkgPath = path.join(abs, 'package.json');
  let pkg = null;
  try {
    pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
  } catch {}
  const lock = readLock(abs);
  const mergedBase = repo
    ? ['origin/main', 'origin/master'].find((ref) => git(abs, ['rev-parse', '--verify', '--quiet', ref + '^{commit}']))
    : null;
  return {
    abs,
    repo: Boolean(repo),
    head,
    modified: lines.filter((l) => !l.startsWith('??')).length,
    untracked: lines.filter((l) => l.startsWith('??')).length,
    package: pkg ? { name: pkg.name ?? null, scripts: pkg.scripts ?? {} } : null,
    existingScript: pkg?.scripts?.[SCRIPT_NAME] ?? null,
    lock,
    mergedBase: mergedBase ?? null,
    srcExists: fs.existsSync(path.join(abs, 'src')),
    node: process.version,
  };
}

export function readLock(abs) {
  try {
    const data = JSON.parse(fs.readFileSync(path.join(abs, LOCK_FILE), 'utf8'));
    return data?.schema === LOCK_SCHEMA && Array.isArray(data.rules) ? data : null;
  } catch {
    return null;
  }
}

// ─── 预览 ─────────────────────────────────────────

const checkerCommand = (base) =>
  `node ${CHECKER_PATH} --dir .${base ? ' --base ' + base : ''}`;

// 由固定修订正文生成锁定条目。
export function lockEntry(fetched, { instance, org, mode, project, base, overrides = {} }) {
  const c = fetched.content;
  return {
    id: fetched.id,
    name: fetched.name,
    revision: String(fetched.revision),
    content_sha256: fetched.content_sha256,
    guidance_only: Boolean(fetched.guidance_only),
    source: { instance_id: instance, org_id: org, mode, project_id: project?.project_id ?? null, dir: project?.dir ?? null },
    checker: c.check ? { name: CHECKER.name, version: CHECKER.version, path: CHECKER_PATH } : null,
    scope: c.scope,
    params: c.params,
    exceptions: c.exceptions,
    stages: c.stages,
    overrides,
    base: base ?? null,
    locked_at: new Date().toISOString(),
  };
}

// 计算预计改动：新增、修改、复用、跳过与越界。`entry` 为准备写入的锁定条目。
export function plan(info, entry) {
  const items = [];
  const conflicts = [];
  const existing = info.lock?.rules.find((r) => r.id === entry.id) ?? null;
  const same =
    existing && existing.revision === entry.revision && existing.content_sha256 === entry.content_sha256;

  // 已有其他来源的同名检查入口：不覆盖
  if (info.existingScript && !info.existingScript.includes(CHECKER_PATH))
    conflicts.push({ kind: 'script', path: 'package.json#/scripts/' + SCRIPT_NAME, current: info.existingScript });

  const lockAfter = {
    schema: LOCK_SCHEMA,
    rules: [...(info.lock?.rules ?? []).filter((r) => r.id !== entry.id), same ? existing : { ...entry, overrides: existing?.overrides ?? entry.overrides }],
  };
  lockAfter.rules.sort((a, b) => (a.id < b.id ? -1 : 1));
  const lockText = JSON.stringify(lockAfter, null, 2) + '\n';
  const lockAbs = path.join(info.abs, LOCK_FILE);
  items.push({
    path: LOCK_FILE,
    action: same ? 'reuse' : fs.existsSync(lockAbs) ? 'modify' : 'add',
    reason: same ? 'sameLock' : existing ? 'upgradeLock' : 'newLock',
    content: same ? null : lockText,
  });

  if (entry.checker) {
    const checkerAbs = path.join(info.abs, ...CHECKER_PATH.split('/'));
    const want = fs.readFileSync(vendoredChecker);
    const have = fileSha(checkerAbs);
    items.push({
      path: CHECKER_PATH,
      action: have === sha256(want) ? 'reuse' : have ? 'modify' : 'add',
      reason: have === sha256(want) ? 'sameChecker' : have ? 'checkerVersion' : 'newChecker',
      content: have === sha256(want) ? null : want,
    });
    if (info.package && !conflicts.some((c) => c.kind === 'script')) {
      const command = checkerCommand(info.mergedBase);
      if (info.existingScript === command) items.push({ path: 'package.json', action: 'reuse', reason: 'sameScript', content: null });
      else {
        const pkgAbs = path.join(info.abs, 'package.json');
        const raw = fs.readFileSync(pkgAbs, 'utf8');
        const data = JSON.parse(raw);
        data.scripts = { ...(data.scripts ?? {}), [SCRIPT_NAME]: command };
        const indent = /^(\s+)"/m.exec(raw)?.[1] ?? '  ';
        items.push({ path: 'package.json', action: 'modify', reason: 'addScript', content: JSON.stringify(data, null, indent) + '\n', detail: command });
      }
    } else if (!info.package) items.push({ path: 'package.json', action: 'skip', reason: 'noPackage', content: null });
  }
  // 根目录 CI 不在作用范围内：只列为待处理
  items.push({ path: '<repo>/CI', action: 'outside', reason: 'ciOutside', content: null });

  const fingerprint = sha256(
    JSON.stringify({
      head: info.head,
      entry: { id: entry.id, revision: entry.revision, sha: entry.content_sha256 },
      files: items.filter((i) => i.content !== null || i.action === 'reuse').map((i) => [i.path, fileSha(path.join(info.abs, ...i.path.split('/')))]),
    }),
  ).slice(0, 16);
  return { items, conflicts, existing, same: Boolean(same), fingerprint };
}

// ─── 写入与撤销 ───────────────────────────────────

const logFile = 'installs.json';
const logKey = (abs, id) => abs + '#' + id;

// 确认后复查指纹；不一致说明预览之后有人改动，停止重算。只写有内容的条目。
export function apply(workspace, dir, entry, previewed) {
  const info = analyze(workspace, dir);
  const now = plan(info, entry);
  if (now.fingerprint !== previewed.fingerprint) return { ok: false, reason: 'stale' };
  const written = [];
  try {
    for (const item of previewed.items) {
      if (item.content === null || !['add', 'modify'].includes(item.action)) continue;
      const abs = path.join(info.abs, ...item.path.split('/'));
      const before = fs.existsSync(abs) ? fs.readFileSync(abs) : null;
      fs.mkdirSync(path.dirname(abs), { recursive: true });
      const temp = abs + '.aipart-' + process.pid;
      fs.writeFileSync(temp, item.content);
      fs.renameSync(temp, abs);
      written.push({
        path: item.path,
        before: before ? before.toString('base64') : null,
        before_sha: before ? sha256(before) : null,
        after_sha: sha256(fs.readFileSync(abs)),
      });
    }
  } catch (error) {
    const restored = revertFiles(info.abs, written);
    return { ok: false, reason: 'writeFailed', message: error.message, restored };
  }
  const data = readJson(logFile) ?? { version: 1, items: {} };
  data.items ??= {};
  data.items[logKey(info.abs, entry.id)] = { revision: entry.revision, at: new Date().toISOString(), files: written };
  writeJson(logFile, data);
  return { ok: true, written: written.map((w) => w.path) };
}

function revertFiles(abs, files) {
  const done = [];
  const manual = [];
  for (const f of [...files].reverse()) {
    const target = path.join(abs, ...f.path.split('/'));
    if (fileSha(target) !== f.after_sha) {
      manual.push(f.path);
      continue;
    }
    if (f.before === null) fs.rmSync(target, { force: true });
    else fs.writeFileSync(target, Buffer.from(f.before, 'base64'));
    done.push(f.path);
  }
  return { done, manual };
}

// 撤销最近一次写入：只还原本次改动且之后未被再次修改的文件；其余列为待人工核对。
export function revert(abs, id) {
  const data = readJson(logFile);
  const record = data?.items?.[logKey(abs, id)];
  if (!record) return null;
  const result = revertFiles(abs, record.files);
  delete data.items[logKey(abs, id)];
  writeJson(logFile, data);
  return { revision: record.revision, ...result };
}

// ─── 检查 ─────────────────────────────────────────

const toScope = (s) => ({ src: s.src, extensions: s.extensions, excludeDirs: s.exclude_dirs, excludeFiles: s.exclude_files });

// 先验证正反例，再对工作区执行实际检查。缺少检查器或基准时标为未验证。
export function runChecks(abs, entry, { base = null, newProject = false } = {}) {
  if (!entry.checker) return { installed: 'guidance', samples: null, workspace: null };
  const limits = {
    limit: Number(entry.overrides?.limit ?? entry.params.limit),
    warnAt: Number(entry.overrides?.warn_at ?? entry.params.warn_at),
  };
  const checkerAbs = path.join(abs, ...CHECKER_PATH.split('/'));
  const installed = fs.existsSync(checkerAbs) ? 'installed' : 'missing';
  const samples = runSamples(
    [
      { name: 'new-limit', lines: limits.limit, expect: limits.limit >= limits.warnAt ? 'warn' : 'pass' },
      { name: 'new-over', lines: limits.limit + 1, expect: 'block' },
      { name: 'history-same', baseline: limits.limit + 346, lines: limits.limit + 346, expect: 'warn' },
      { name: 'history-grow', baseline: limits.limit + 346, lines: limits.limit + 347, expect: 'block' },
    ],
    limits,
  );
  const workspace = checkWorkspace({ dir: abs, base, newProject, limits, scope: toScope(entry.scope) });
  return { installed, samples, workspace, limits };
}
