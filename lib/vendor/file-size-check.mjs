#!/usr/bin/env node
// aipart 文件规模检查器（ARCH-001 的适配器）。单文件、只依赖 Node.js 内置模块，可原样复制到项目内运行。
//
// 统一口径（投稿样例、本地预览、实际检查共用）：
// - 范围：作用目录下的 src；覆盖 .js .jsx .ts .tsx；排除依赖、构建产物、生成目录、测试目录与测试文件。
// - 计数：文本物理行，空行与注释计入。空文件为 0 行；统一 \r\n、\r 为 \n；末尾换行不额外计一行。
// - 允许上限：新文件为 limit；已合并基准中已有的文件取 max(limit, 基准行数)，不得继续增长。
// - 基准：只认可核实的已合并引用（如 origin/main）。没有时标为工作区预检，超限文件记为「无法确定基准」，不默认为通过。
// - 改名：纯改名沿用历史；复制按新增；改名且内容变化记为待复核。删除的文件不判超限。
//
// 用法：
//   node file-size-check.mjs --dir <作用目录> [--base <已合并引用>] [--new-project] [--limit 400] [--warn-at 350] [--json]
//   node file-size-check.mjs --samples <样例.json> [--limit 400] [--warn-at 350] [--json]
// 退出码：0 通过；1 有阻断；2 用法或环境错误；3 无阻断但有未验证项。

import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';

export const CHECKER = { name: 'aipart.file-size-check', version: '1.0.0' };
export const REPORT_SCHEMA = 'aipart.file-size-report/v1';

/** 第 1 版默认口径。修订发布时随正文固定，检查时以锁定的修订为准。 */
export const DEFAULT_SCOPE = Object.freeze({
  src: 'src',
  extensions: ['.js', '.jsx', '.ts', '.tsx'],
  excludeDirs: [
    'node_modules', 'dist', 'build', 'out', 'coverage', '.next', '.turbo', '.vite',
    'generated', '__generated__', '__tests__', '__mocks__', 'test', 'tests',
  ],
  excludeFiles: ['*.test.*', '*.spec.*', '*.d.ts', '*.gen.*', '*.generated.*'],
});

export const DEFAULT_LIMITS = Object.freeze({ limit: 400, warnAt: 350 });

// ─── 计数与判定（纯函数） ─────────────────────────────

/** 物理行数。 */
export function countLines(text) {
  const s = String(text).replace(/\r\n?/g, '\n');
  if (s.length === 0) return 0;
  let n = 0;
  for (let i = 0; i < s.length; i++) if (s.charCodeAt(i) === 10) n++;
  return s.endsWith('\n') ? n : n + 1;
}

/**
 * 单文件判定。
 * @param {{ lines: number, baseline?: number | null, limits?: { limit: number, warnAt: number } }} input
 *   baseline 为已合并基准中的行数；新文件为 null/undefined。
 * @returns {{ status: 'pass' | 'warn' | 'block', allowed: number, reason: string }}
 */
export function judge({ lines, baseline = null, limits = DEFAULT_LIMITS }) {
  const { limit, warnAt } = limits;
  const historical = typeof baseline === 'number' && baseline > limit;
  const allowed = historical ? baseline : limit;
  if (lines > allowed) {
    return {
      status: 'block',
      allowed,
      reason: historical ? `历史超限文件继续增长（已合并 ${baseline} 行）` : `超过上限 ${limit} 行`,
    };
  }
  if (historical) return { status: 'warn', allowed, reason: `历史超限文件未增长（已合并 ${baseline} 行）` };
  if (lines >= warnAt) return { status: 'warn', allowed, reason: `达到提醒线 ${warnAt} 行` };
  return { status: 'pass', allowed, reason: '' };
}

function globToRegExp(glob) {
  const body = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*').replace(/\?/g, '[^/]');
  return new RegExp(`^${body}$`);
}

/** 路径（相对作用目录）是否在统计范围内。 */
export function inScope(path, scope = DEFAULT_SCOPE) {
  const parts = path.split('/');
  if (parts[0] !== scope.src || parts.length < 2) return false;
  const base = parts[parts.length - 1];
  if (parts.slice(1, -1).some((p) => scope.excludeDirs.includes(p))) return false;
  if (!scope.extensions.some((ext) => base.endsWith(ext))) return false;
  if (scope.excludeFiles.some((g) => globToRegExp(g).test(base))) return false;
  return true;
}

// ─── 样例验证 ─────────────────────────────────────

/**
 * 用合成内容跑验证样例。样例：{ name, baseline?: number|null, lines: number, expect: 'pass'|'warn'|'block' }。
 * warn 与 pass 都表示允许合并；expect 写 pass 时实际为 warn 视为不一致，便于发现提醒线偏差。
 */
export function runSamples(samples, limits = DEFAULT_LIMITS) {
  const results = samples.map((s) => {
    const text = Array.from({ length: s.lines }, (_, i) => `// line ${i + 1}`).join('\n') + (s.lines ? '\n' : '');
    const lines = countLines(text);
    const verdict = judge({ lines, baseline: s.baseline ?? null, limits });
    return {
      name: s.name,
      baseline: s.baseline ?? null,
      lines,
      expect: s.expect,
      actual: verdict.status,
      allowed: verdict.allowed,
      ok: verdict.status === s.expect,
    };
  });
  return {
    schema: 'aipart.file-size-samples/v1',
    checker: CHECKER,
    limits,
    ok: results.every((r) => r.ok),
    results,
  };
}

/** ARCH-001 第 1 版的边界样例（合成，不含任何项目代码）。 */
export const ARCH_001_SAMPLES = Object.freeze([
  { name: '新文件 349 行', lines: 349, expect: 'pass' },
  { name: '新文件 350 行', lines: 350, expect: 'warn' },
  { name: '新文件 400 行', lines: 400, expect: 'warn' },
  { name: '新文件 401 行', lines: 401, expect: 'block' },
  { name: '已合并 746 行，本次持平', baseline: 746, lines: 746, expect: 'warn' },
  { name: '已合并 746 行，本次 747 行', baseline: 746, lines: 747, expect: 'block' },
  { name: '缩短为 700 行（未合并，基准仍为 746）', baseline: 746, lines: 700, expect: 'warn' },
  { name: '700 行合并后增至 701 行', baseline: 700, lines: 701, expect: 'block' },
  { name: '380 行已合并，增至 401 行', baseline: 380, lines: 401, expect: 'block' },
]);

// ─── 工作区检查 ───────────────────────────────────

function git(cwd, args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 64 * 1024 * 1024 });
}

function tryGit(cwd, args) {
  try {
    return git(cwd, args);
  } catch {
    return null;
  }
}

function walk(root, dir, out) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of names.sort()) {
    const abs = join(dir, name);
    const info = lstatSync(abs, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink()) continue;
    if (info.isDirectory()) walk(root, abs, out);
    else if (info.isFile()) out.push(relative(root, abs).split(sep).join('/'));
  }
}

/** 已合并基准中各路径的行数（相对作用目录）。 */
function baselineLines(repo, ref, dirInRepo, paths) {
  const map = new Map();
  for (const p of paths) {
    const full = dirInRepo ? `${dirInRepo}/${p}` : p;
    const blob = tryGit(repo, ['show', `${ref}:${full}`]);
    if (blob !== null) map.set(p, countLines(blob));
  }
  return map;
}

/** 基准与工作区之间的改名、复制（相对作用目录）。 */
function renames(repo, ref, dirInRepo) {
  const out = new Map();
  const raw = tryGit(repo, ['diff', '--name-status', '-M', '-C', '--find-copies-harder', ref, '--', dirInRepo || '.']);
  if (!raw) return out;
  const strip = (p) => (dirInRepo && p.startsWith(`${dirInRepo}/`) ? p.slice(dirInRepo.length + 1) : p);
  for (const line of raw.split('\n')) {
    const [code, from, to] = line.split('\t');
    if (!code || !to) continue;
    const kind = code[0];
    const score = Number(code.slice(1));
    if (kind === 'R') out.set(strip(to), { kind: score === 100 ? 'rename' : 'moved_changed', from: strip(from) });
    if (kind === 'C') out.set(strip(to), { kind: 'copy', from: strip(from) });
  }
  return out;
}

/**
 * 检查作用目录。
 * @param {{ dir: string, base?: string | null, newProject?: boolean, limits?: object, scope?: object }} options
 */
export function checkWorkspace({ dir, base = null, newProject = false, limits = DEFAULT_LIMITS, scope = DEFAULT_SCOPE }) {
  const root = resolve(dir);
  const files = [];
  walk(root, join(root, scope.src), files);
  const targets = files.filter((p) => inScope(p, scope));

  const repo = tryGit(root, ['rev-parse', '--show-toplevel'])?.trim() ?? null;
  const dirInRepo = repo ? relative(repo, root).split(sep).join('/') : '';
  let mode = newProject ? 'new_project' : 'workspace_precheck';
  let baseInfo = null;
  if (!newProject && base && repo) {
    const commit = tryGit(repo, ['rev-parse', '--verify', `${base}^{commit}`])?.trim();
    if (commit) {
      mode = 'merged_baseline';
      baseInfo = { ref: base, commit };
    }
  }
  const head = repo ? tryGit(repo, ['rev-parse', 'HEAD'])?.trim() ?? null : null;

  const moved = mode === 'merged_baseline' ? renames(repo, baseInfo.commit, dirInRepo) : new Map();
  const lookups = new Set(targets);
  for (const m of moved.values()) lookups.add(m.from);
  const baseLines = mode === 'merged_baseline' ? baselineLines(repo, baseInfo.commit, dirInRepo, lookups) : new Map();

  const results = [];
  for (const path of targets) {
    let text;
    try {
      text = readFileSync(join(root, path), 'utf8');
    } catch {
      results.push({ path, lines: null, allowed: null, baseline: null, status: 'unreadable', reason: '读取失败' });
      continue;
    }
    const lines = countLines(text);
    if (mode === 'new_project') {
      results.push({ path, lines, baseline: null, ...judge({ lines, baseline: null, limits }) });
      continue;
    }
    if (mode === 'workspace_precheck') {
      const v = judge({ lines, baseline: null, limits });
      if (v.status === 'block') {
        results.push({ path, lines, allowed: null, baseline: null, status: 'unknown_baseline', reason: '超过上限但没有可核实的已合并基准，无法判断历史额度' });
      } else {
        results.push({ path, lines, baseline: null, ...v });
      }
      continue;
    }
    const m = moved.get(path);
    if (m?.kind === 'moved_changed') {
      const v = judge({ lines, baseline: null, limits });
      results.push({
        path,
        lines,
        baseline: null,
        from: m.from,
        ...(v.status === 'block' ? { allowed: v.allowed, status: 'needs_review', reason: '移动且内容有变化，不能沿用历史额度，需复核' } : v),
      });
      continue;
    }
    const baseline = m?.kind === 'copy' ? null : (baseLines.get(m?.kind === 'rename' ? m.from : path) ?? null);
    results.push({ path, lines, baseline, ...(m ? { from: m.from, origin: m.kind } : {}), ...judge({ lines, baseline, limits }) });
  }

  const count = (s) => results.filter((r) => r.status === s).length;
  const summary = {
    files: results.length,
    pass: count('pass'),
    warn: count('warn'),
    block: count('block'),
    needs_review: count('needs_review'),
    unknown_baseline: count('unknown_baseline'),
    unreadable: count('unreadable'),
  };
  return {
    schema: REPORT_SCHEMA,
    checker: CHECKER,
    mode,
    base: baseInfo,
    head,
    limits,
    scope,
    ok: summary.block === 0,
    verified: summary.needs_review + summary.unknown_baseline + summary.unreadable === 0,
    summary,
    // 只输出需要关注的文件，避免大目录刷屏
    files: results.filter((r) => r.status !== 'pass'),
  };
}

// ─── 命令行 ───────────────────────────────────────

function parse(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--json' || a === '--new-project') opts[a.slice(2)] = true;
    else if (a.startsWith('--') && i + 1 < argv.length) opts[a.slice(2)] = argv[++i];
    else throw new Error(`无法识别的参数 ${a}`);
  }
  return opts;
}

const STATUS_TEXT = {
  pass: '通过',
  warn: '提醒',
  block: '阻断',
  needs_review: '待复核',
  unknown_baseline: '无法确定基准',
  unreadable: '读取失败',
};

export function main(argv) {
  let opts;
  try {
    opts = parse(argv);
  } catch (e) {
    console.error(`✗ ${e.message}`);
    return 2;
  }
  const limits = {
    limit: opts.limit ? Number(opts.limit) : DEFAULT_LIMITS.limit,
    warnAt: opts['warn-at'] ? Number(opts['warn-at']) : DEFAULT_LIMITS.warnAt,
  };
  if (!Number.isInteger(limits.limit) || !Number.isInteger(limits.warnAt) || limits.warnAt > limits.limit) {
    console.error('✗ 上限或提醒线无效');
    return 2;
  }
  if (opts.samples) {
    const report = runSamples(JSON.parse(readFileSync(opts.samples, 'utf8')), limits);
    if (opts.json) console.log(JSON.stringify(report, null, 2));
    else for (const r of report.results) console.log(`${r.ok ? '✓' : '✗'} ${r.name}：预期${STATUS_TEXT[r.expect]}，实测${STATUS_TEXT[r.actual]}`);
    return report.ok ? 0 : 1;
  }
  if (!opts.dir) {
    console.error('✗ 缺少 --dir');
    return 2;
  }
  const report = checkWorkspace({ dir: opts.dir, base: opts.base ?? null, newProject: Boolean(opts['new-project']), limits });
  if (opts.json) console.log(JSON.stringify(report, null, 2));
  else {
    const label = { merged_baseline: `已合并基准 ${report.base?.ref}`, workspace_precheck: '工作区预检（没有可核实的已合并基准）', new_project: '按新工程全量检查' }[report.mode];
    console.log(`文件规模检查 ${CHECKER.version} · ${label} · 上限 ${limits.limit} 行，提醒线 ${limits.warnAt} 行`);
    for (const f of report.files) {
      console.log(`  ${STATUS_TEXT[f.status]}  ${f.path}  ${f.lines ?? '—'} 行 / 允许 ${f.allowed ?? '—'}${f.reason ? `  ${f.reason}` : ''}`);
    }
    const s = report.summary;
    console.log(`共 ${s.files} 个文件：阻断 ${s.block}，提醒 ${s.warn}，待复核 ${s.needs_review}，无法确定基准 ${s.unknown_baseline}，读取失败 ${s.unreadable}`);
  }
  if (!report.ok) return 1;
  return report.verified ? 0 : 3;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  process.exitCode = main(process.argv.slice(2));
}
