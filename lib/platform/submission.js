// 规则投稿：把本地规则整理成字段白名单内的正文，本机脱敏、验证、计算摘要，再交给 Platform。
// - 只发送白名单字段。完整工程、个人路径、数据库、对话、令牌和原日志留在本地。
// - 敏感内容在本机先拦截，只报告位置与原因，不回显原文。
// - 可检查的规则只引用随 CLI 交付的已获准适配器；没有可靠检查时只能以「仅指导」送审。
import { createHash, randomUUID } from 'node:crypto';
import { readJson, writeJson } from './files.js';
import { CHECKER, DEFAULT_LIMITS, DEFAULT_SCOPE, runSamples, ARCH_001_SAMPLES } from '../vendor/file-size-check.mjs';

export const RULE_SCHEMA = 'aipart.rule-submission/v1';
export const CATEGORIES = ['architecture', 'coding', 'testing', 'security', 'other'];
export const MIN_ENGINE = 'node>=22.13';

// 键排序的紧凑 JSON，与平台摘要算法一致。
export function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return '{' + keys.map((k) => JSON.stringify(k) + ':' + canonicalJson(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

export const contentSha256 = (content) => createHash('sha256').update(canonicalJson(content)).digest('hex');

// 与平台 content_scan 同一组规则。只返回位置与原因。
const SENSITIVE = [
  ['privateKey', /-----BEGIN (?:RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----/],
  ['awsKey', /\bAKIA[0-9A-Z]{16}\b/],
  ['githubToken', /\bgh[pousr]_[A-Za-z0-9]{36,}\b/],
  ['gitlabToken', /\bglpat-[A-Za-z0-9_-]{20,}\b/],
  ['npmToken', /\bnpm_[A-Za-z0-9]{36}\b/],
  ['slackToken', /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/],
  ['registryAuth', /(?:_authToken|_auth|_password)\s*=/],
  ['urlPassword', /\b[a-z][a-z0-9+.-]*:\/\/[^\s/:@'"]+:[^\s/@'"]+@/i],
  ['secretAssign', /\b(?:password|passwd|secret|api[_-]?key|access[_-]?token|private[_-]?key)\b\s*[:=]\s*['"][^'"\s]{8,}['"]/i],
  ['macPath', /\/Users\/[A-Za-z0-9._-]+\//],
  ['linuxPath', /\/home\/[A-Za-z0-9._-]+\//],
  ['windowsPath', /[A-Za-z]:\\Users\\[^\\\s]+\\/],
];

// 递归扫描正文中的全部字符串，位置为 JSON Pointer。`extra` 为本机需要额外拦截的文本（如仓库根路径）。
export function scanContent(value, extra = [], pointer = '') {
  const out = [];
  if (typeof value === 'string') {
    for (const [reason, re] of SENSITIVE) if (re.test(value)) out.push({ location: pointer || '/', reason });
    for (const text of extra) if (text && value.includes(text)) out.push({ location: pointer || '/', reason: 'localPath' });
  } else if (Array.isArray(value)) {
    value.forEach((v, i) => out.push(...scanContent(v, extra, pointer + '/' + i)));
  } else if (value && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) out.push(...scanContent(v, extra, pointer + '/' + k));
  }
  return out;
}

const stageLevel = (level) => (level === 'error' ? 'error' : level === 'warn' ? 'warn' : 'off');

// 本地规则 → 送审草稿。只取规则正文里可通用的部分；个人决定、备注、落地记录与失败日志不进入草稿。
// `scope` 为相对作用目录的统计范围；本地规则写整个仓库而只获准子目录时，由调用方缩小范围。
export function draftFrom(rule, { checkable, team = '', source = '', stacks = [], category = 'architecture' }) {
  const stages = {
    code: stageLevel(rule.stages?.code),
    commit: stageLevel(rule.stages?.commit),
    ci: stageLevel(rule.stages?.ci),
  };
  const draft = {
    schema: RULE_SCHEMA,
    name: rule.title.slice(0, 80),
    category,
    team,
    source,
    stacks,
    constraint: rule.content,
    scope: {
      src: DEFAULT_SCOPE.src,
      extensions: [...DEFAULT_SCOPE.extensions],
      exclude_dirs: [...DEFAULT_SCOPE.excludeDirs],
      exclude_files: [...DEFAULT_SCOPE.excludeFiles],
    },
    params: checkable ? { limit: DEFAULT_LIMITS.limit, warn_at: DEFAULT_LIMITS.warnAt } : {},
    exceptions: rule.exceptions ?? '',
    fix: '',
    stages,
    check: checkable
      ? { adapter: CHECKER.name, adapter_version: CHECKER.version, min_engine: MIN_ENGINE }
      : null,
    samples: [],
    visibility: 'org',
    suggested_template: null,
    compat: '',
  };
  if (!checkable) {
    // 仅指导不能声明拦截
    for (const k of Object.keys(draft.stages)) if (draft.stages[k] === 'error') draft.stages[k] = 'warn';
  }
  return draft;
}

// 用随 CLI 交付的检查器跑样例，把实测结果写回草稿。没有自定义样例时用 ARCH-001 的边界样例。
export function verifySamples(draft) {
  if (!draft.check) return { ok: true, results: [], guidanceOnly: true };
  const limits = { limit: Number(draft.params.limit), warnAt: Number(draft.params.warn_at) };
  const samples = draft.samples.length
    ? draft.samples.map(({ name, baseline, lines, expect }) => ({ name, baseline, lines, expect }))
    : ARCH_001_SAMPLES.map(({ name, baseline, lines, expect }) => ({ name, baseline: baseline ?? null, lines, expect }));
  const report = runSamples(samples, limits);
  draft.samples = report.results.map((r) => ({
    name: r.name,
    baseline: r.baseline,
    lines: r.lines,
    expect: r.expect,
    actual: r.actual,
  }));
  return { ok: report.ok, results: report.results, checker: report.checker, guidanceOnly: false };
}

// 本地校验：与平台同一口径的必填与范围检查，定位到字段。
export function localProblems(draft) {
  const p = [];
  const need = (field, value, max) => {
    if (typeof value !== 'string' || !value.trim()) p.push({ location: field, reason: 'required' });
    else if (value.length > max) p.push({ location: field, reason: 'tooLong' });
  };
  need('/name', draft.name, 80);
  need('/team', draft.team, 80);
  need('/source', draft.source, 500);
  need('/constraint', draft.constraint, 4000);
  need('/fix', draft.fix, 2000);
  if (!CATEGORIES.includes(draft.category)) p.push({ location: '/category', reason: 'unknownCategory' });
  if (!draft.stacks.length || draft.stacks.length > 10) p.push({ location: '/stacks', reason: 'stacks' });
  if (draft.check && !draft.samples.length) p.push({ location: '/samples', reason: 'samplesRequired' });
  for (const [i, s] of draft.samples.entries())
    if (s.expect !== s.actual) p.push({ location: '/samples/' + i, reason: 'sampleMismatch' });
  return p;
}

// ─── 本机投稿记录 ─────────────────────────────────
// 每次正式发送前保存请求标识；结果待确认时用它向平台找回回执，切换身份时不沿用。

const recordsFile = 'submissions.json';

const readRecords = () => {
  const data = readJson(recordsFile);
  return Array.isArray(data?.items) ? data.items : [];
};

const inScope = (r, scope) =>
  r.instance_id === scope.instance_id && r.user_id === scope.user_id && r.org_id === scope.org_id;

export function findRecord(scope, workspace, localKey) {
  return readRecords().find((r) => inScope(r, scope) && r.workspace === workspace && r.local_key === localKey) ?? null;
}

export const scopeRecords = (scope) => readRecords().filter((r) => inScope(r, scope));

// 新请求标识：只在用户确认发送时生成。同一内容重试沿用原标识。
export function pendingRecord(scope, workspace, localKey, sha, previous) {
  const keep = previous && previous.state === 'pending_result' && previous.content_sha256 === sha;
  return {
    ...scope,
    workspace,
    local_key: localKey,
    content_sha256: sha,
    idempotency_key: keep ? previous.idempotency_key : 'sub-' + randomUUID(),
    series_id: previous?.series_id ?? null,
    entry_id: previous?.entry_id ?? null,
    state: 'pending_result',
    updated_at: new Date().toISOString(),
  };
}

export function saveRecord(record) {
  const items = readRecords().filter(
    (r) => !(inScope(r, record) && r.workspace === record.workspace && r.local_key === record.local_key),
  );
  items.push({ ...record, updated_at: new Date().toISOString() });
  writeJson(recordsFile, { version: 1, items });
}
