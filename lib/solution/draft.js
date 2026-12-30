// 统一工程解决方案本地明文草稿协议（aipart-solution/v1）：
// - 物理隔离网页展示层（presentation.json）与消费端冻结执行载荷（payload/*）。
// - 计算与服务端逐字节一致的规范化 SHA-256 payload_digest。
// - 支持用户在本地编辑器自由增删约束与代码骨架、非阻断密钥定位提醒、绑定载荷摘要的本地验证记录。
import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { localRoot } from '../project/storage.js';

export const SOLUTION_SCHEMA = 'aipart-solution/v1';

const SECRET_PATTERNS = [
  { label: 'OpenAI/API Key', re: /\bsk-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'GitLab PAT', re: /\bglpat-[A-Za-z0-9_-]{16,}\b/ },
  { label: 'GitHub PAT', re: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/ },
  { label: 'JWT Token', re: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/ },
  { label: 'Generic Credential', re: /\b(?:api[_-]?key|access[_-]?token|secret|password)\s*[:=]\s*["']?[^\s"',;]{10,}/i },
];

export function canonicalJsonString(value) {
  if (value === null || value === undefined) return 'null';
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (Array.isArray(value)) {
    return '[' + value.map((item) => canonicalJsonString(item === undefined ? null : item)).join(',') + ']';
  }
  if (typeof value === 'object') {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return '{' + keys.map((k) => `${JSON.stringify(k)}:${canonicalJsonString(value[k])}`).join(',') + '}';
  }
  return 'null';
}

export function computePayloadDigest(payload) {
  const canonical = canonicalJsonString(payload);
  return 'sha256:' + createHash('sha256').update(canonical, 'utf8').digest('hex');
}

export function parseSemver(raw) {
  if (typeof raw !== 'string') return null;
  const parts = raw.trim().split('.');
  if (parts.length !== 3) return null;
  const nums = [];
  for (const part of parts) {
    if (!/^(?:0|[1-9]\d{0,11})$/.test(part)) return null;
    nums.push(Number(part));
  }
  return nums;
}

export function validSemver(raw) {
  return parseSemver(raw) !== null;
}

export function compareSemver(a, b) {
  const pa = parseSemver(a);
  const pb = parseSemver(b);
  if (!pa || !pb) throw Error(`Invalid semver comparison: ${a} vs ${b}`);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}

export function suggestNextVersion(current, bump = 'patch') {
  const parsed = parseSemver(current);
  if (!parsed) return '1.0.0';
  const [maj, min, pat] = parsed;
  if (bump === 'major') return `${maj + 1}.0.0`;
  if (bump === 'minor') return `${maj}.${min + 1}.0`;
  return `${maj}.${min}.${pat + 1}`;
}

export function validStableId(raw) {
  return typeof raw === 'string' && /^[\w-]{2,64}$/.test(raw.trim());
}

export function validSlug(raw) {
  return typeof raw === 'string' && /^[a-z0-9][a-z0-9_-]{1,62}$/.test(raw.trim());
}

export function slugify(raw, fallback = 'solution') {
  const ascii = String(raw ?? '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-_]+|[-_]+$/g, '');
  if (ascii.length >= 2) return ascii.slice(0, 62);
  const suffix = createHash('sha256').update(String(raw ?? fallback)).digest('hex').slice(0, 8);
  return `${fallback}-${suffix}`.slice(0, 62);
}

export function newSolutionId() {
  return 'sol-' + randomUUID().replace(/-/g, '').slice(0, 16);
}

export function newConstraintId(seed = '') {
  if (validStableId(seed)) return seed.trim();
  return 'c-' + randomUUID().replace(/-/g, '').slice(0, 12);
}

export function draftsRoot(root) {
  return path.join(localRoot(root), 'drafts');
}

export function resolveDraftDir(root, draftRef) {
  if (draftRef) {
    const asPath = path.resolve(root, draftRef);
    if (fs.existsSync(path.join(asPath, 'payload')) || path.isAbsolute(draftRef) || draftRef.includes(path.sep) || draftRef.startsWith('.')) {
      return asPath;
    }
    return path.join(draftsRoot(root), slugify(draftRef));
  }
  const base = draftsRoot(root);
  if (!fs.existsSync(base)) throw Error('当前项目尚无本地解决方案草稿，请先运行 `aipart distill` 生成草稿');
  const entries = fs
    .readdirSync(base, { withFileTypes: true })
    .filter((d) => d.isDirectory() && fs.existsSync(path.join(base, d.name, 'payload', 'manifest.json')))
    .map((d) => ({
      dir: path.join(base, d.name),
      mtime: fs.statSync(path.join(base, d.name, 'payload', 'manifest.json')).mtimeMs,
    }))
    .sort((a, b) => b.mtime - a.mtime);
  if (!entries.length) throw Error('当前项目尚无有效的解决方案草稿，请先运行 `aipart distill`');
  return entries[0].dir;
}

function safeRelScaffoldPath(rel) {
  const norm = String(rel ?? '').trim().replace(/\\/g, '/').replace(/^\/+/, '');
  if (!norm || norm.includes(':')) return null;
  const parts = norm.split('/');
  if (parts.some((p) => !p || p === '.' || p === '..' || p === '.git' || p === '.aipart')) return null;
  return norm;
}

function formatConstraintMarkdown(c) {
  const header = [
    '---',
    `constraint_id: ${c.constraint_id}`,
    `title: ${JSON.stringify(c.title)}`,
    `scope: ${JSON.stringify(c.scope || '.')}`,
    `trigger: ${JSON.stringify(c.trigger || '')}`,
    `requires_scaffold: ${Boolean(c.requires_scaffold)}`,
    `requires_scaffold_reason: ${JSON.stringify(c.requires_scaffold_reason || '')}`,
    `check_ids: ${JSON.stringify(Array.isArray(c.check_ids) ? c.check_ids : [])}`,
    '---',
    '',
    '## Why',
    '',
    String(c.why ?? '').trim(),
    '',
    '## What',
    '',
    String(c.what ?? '').trim(),
    '',
  ];
  return header.join('\n');
}

function parseFrontmatterValue(raw) {
  const trimmed = raw.trim();
  if (trimmed === 'true') return true;
  if (trimmed === 'false') return false;
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed);
    } catch {
      // 按普通文本兜底
    }
  }
  return trimmed.replace(/^['"]|['"]$/g, '');
}

export function parseConstraintMarkdown(text, fallbackId) {
  const raw = String(text ?? '').replace(/\r\n/g, '\n');
  const meta = {};
  let body = raw;
  if (raw.startsWith('---\n')) {
    const end = raw.indexOf('\n---\n', 4);
    if (end > 0) {
      const fmLines = raw.slice(4, end).split('\n');
      for (const line of fmLines) {
        const idx = line.indexOf(':');
        if (idx > 0) {
          const k = line.slice(0, idx).trim();
          meta[k] = parseFrontmatterValue(line.slice(idx + 1));
        }
      }
      body = raw.slice(end + 5);
    }
  }

  let title = typeof meta.title === 'string' ? meta.title.trim() : '';
  const headingMatch = body.match(/^#\s+(.+)$/m);
  if (!title && headingMatch) title = headingMatch[1].trim();

  const whyMatch = body.match(/##\s+Why\s*\n([\s\S]*?)(?=\n##\s+What\b|$)/i);
  const whatMatch = body.match(/##\s+What\s*\n([\s\S]*?)$/i);
  let why = whyMatch ? whyMatch[1].trim() : '';
  let what = whatMatch ? whatMatch[1].trim() : '';
  if (!why && !what) {
    const cleaned = body.replace(/^#\s+.+$/m, '').trim();
    why = '源自项目实践提炼的防错边界';
    what = cleaned;
  } else if (!why) {
    why = '避免常见实现偏差与回归风险';
  }

  const constraintId = validStableId(String(meta.constraint_id ?? ''))
    ? String(meta.constraint_id).trim()
    : newConstraintId(fallbackId);

  return {
    constraint_id: constraintId,
    title: title || constraintId,
    why,
    what,
    scope: typeof meta.scope === 'string' && meta.scope.trim() ? meta.scope.trim() : '.',
    trigger: typeof meta.trigger === 'string' ? meta.trigger.trim() : '',
    requires_scaffold: Boolean(meta.requires_scaffold),
    requires_scaffold_reason:
      typeof meta.requires_scaffold_reason === 'string' ? meta.requires_scaffold_reason.trim() : '',
    check_ids: Array.isArray(meta.check_ids)
      ? meta.check_ids.map((s) => String(s).trim()).filter(Boolean)
      : [],
  };
}

function listFilesRecursive(baseDir, relPrefix = '') {
  if (!fs.existsSync(baseDir)) return [];
  const results = [];
  for (const entry of fs.readdirSync(baseDir, { withFileTypes: true })) {
    if (entry.name.startsWith('.DS_Store')) continue;
    const rel = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    const full = path.join(baseDir, entry.name);
    if (entry.isSymbolicLink()) throw Error(`草稿目录不允许包含符号链接：${rel}`);
    if (entry.isDirectory()) results.push(...listFilesRecursive(full, rel));
    else if (entry.isFile()) results.push({ rel, full });
  }
  return results.sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
}

export function normalizePayloadObject({
  solutionId,
  slug,
  version,
  summary = '',
  environment = {},
  parameters = [],
  constraints = [],
  scaffolds = [],
  steps = [],
  checks = [],
  derivedFrom = null,
}) {
  if (!validStableId(solutionId)) throw Error(`方案 ID 无效：${solutionId}`);
  if (!validSlug(slug)) throw Error(`方案地址标识无效（须为 2~63 位小写字母、数字、连字符或下划线）：${slug}`);
  if (!validSemver(version)) throw Error(`版本号必须为 major.minor.patch 语义化版本：${version}`);
  if (!constraints.length && !scaffolds.length) {
    throw Error('方案草稿至少需要包含一条工程约束或一个代码骨架文件');
  }

  const normalizedChecks = checks.map((ch, idx) => {
    const id = validStableId(ch.id) ? ch.id.trim() : `check-${idx + 1}`;
    const name = String(ch.name ?? id).trim();
    const command = String(ch.command ?? '').trim();
    if (!name || !command) throw Error(`检查项 ${id} 缺少名称或命令`);
    return {
      id,
      name,
      command,
      working_dir: String(ch.working_dir ?? '.').trim() || '.',
    };
  });
  const checkIdSet = new Set(normalizedChecks.map((c) => c.id));

  const normalizedScaffolds = scaffolds.map((f) => {
    const cleanPath = safeRelScaffoldPath(f.path);
    if (!cleanPath) throw Error(`代码骨架路径不安全或无效：${f.path}`);
    return {
      path: cleanPath,
      content: String(f.content ?? ''),
      description: String(f.description ?? '').trim(),
    };
  });

  const seenIds = new Set();
  const normalizedConstraints = constraints.map((c) => {
    const cid = String(c.constraint_id ?? '').trim();
    if (!validStableId(cid)) throw Error(`约束 ID 无效：${cid}`);
    if (seenIds.has(cid)) throw Error(`草稿中存在重复的约束 ID：${cid}`);
    seenIds.add(cid);
    const title = String(c.title ?? '').trim();
    const why = String(c.why ?? '').trim();
    const what = String(c.what ?? '').trim();
    if (!title || !why || !what) {
      throw Error(`约束 ${cid} 必须包含非空的标题、Why（踩坑原因）与 What（执行要求）`);
    }
    const reqScaffold = Boolean(c.requires_scaffold);
    if (reqScaffold && !normalizedScaffolds.length) {
      throw Error(`约束 ${cid} 标记了 requires_scaffold，但草稿中没有任何代码骨架文件`);
    }
    const refs = (Array.isArray(c.check_ids) ? c.check_ids : [])
      .map((s) => String(s).trim())
      .filter(Boolean);
    for (const refId of refs) {
      if (!checkIdSet.has(refId)) throw Error(`约束 ${cid} 引用了不存在的检查项 ID：${refId}`);
    }
    return {
      constraint_id: cid,
      title,
      why,
      what,
      scope: String(c.scope ?? '.').trim() || '.',
      trigger: String(c.trigger ?? '').trim(),
      requires_scaffold: reqScaffold,
      requires_scaffold_reason: String(c.requires_scaffold_reason ?? '').trim(),
      check_ids: refs,
    };
  });

  const normalizedSteps = steps.map((s, idx) => ({
    id: validStableId(s.id) ? s.id.trim() : `step-${idx + 1}`,
    title: String(s.title ?? `步骤 ${idx + 1}`).trim(),
    detail: String(s.detail ?? '').trim(),
    commands: (Array.isArray(s.commands) ? s.commands : [])
      .map((cmd) => String(cmd).trim())
      .filter(Boolean),
    working_dir: String(s.working_dir ?? '.').trim() || '.',
  }));

  const normalizedParams = parameters.map((p) => {
    const key = String(p.key ?? '').trim();
    if (!key || !/^[\w-]+$/.test(key)) throw Error(`骨架参数名无效：${key}`);
    return {
      key,
      label: String(p.label ?? key).trim(),
      description: String(p.description ?? '').trim(),
      default_value: String(p.default_value ?? ''),
      required: Boolean(p.required),
    };
  });

  const payload = {
    schema: SOLUTION_SCHEMA,
    solution_id: solutionId.trim(),
    slug: slug.trim(),
    version: version.trim(),
    summary: String(summary ?? '').trim(),
    environment: {
      stacks: (Array.isArray(environment.stacks) ? environment.stacks : [])
        .map((s) => String(s).trim())
        .filter(Boolean),
      projects: (Array.isArray(environment.projects) ? environment.projects : [])
        .map((s) => String(s).trim())
        .filter(Boolean),
      runtime: String(environment.runtime ?? '').trim(),
      notes: String(environment.notes ?? '').trim(),
    },
    parameters: normalizedParams,
    constraints: normalizedConstraints,
    scaffolds: normalizedScaffolds,
    steps: normalizedSteps,
    checks: normalizedChecks,
  };

  if (derivedFrom && derivedFrom.solution_id && derivedFrom.version) {
    payload.derived_from = {
      solution_id: String(derivedFrom.solution_id).trim(),
      address: String(derivedFrom.address ?? '').trim(),
      version: String(derivedFrom.version).trim(),
      constraint_map:
        derivedFrom.constraint_map && typeof derivedFrom.constraint_map === 'object'
          ? Object.fromEntries(
              Object.entries(derivedFrom.constraint_map).map(([k, v]) => [String(k), String(v)]),
            )
          : {},
    };
  }
  return payload;
}

export function writeDraft(draftDir, spec) {
  const metaPath = path.join(draftDir, '.draft-meta.json');
  const prevMeta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};
  const solutionId = spec.solution_id || prevMeta.solution_id || newSolutionId();
  const slug = slugify(spec.slug || prevMeta.slug || spec.presentation?.title || 'solution');
  const version = spec.version || prevMeta.version || '1.0.0';

  const payload = normalizePayloadObject({
    solutionId,
    slug,
    version,
    summary: spec.summary ?? spec.payload?.summary ?? '',
    environment: spec.environment ?? spec.payload?.environment ?? {},
    parameters: spec.parameters ?? spec.payload?.parameters ?? [],
    constraints: spec.constraints ?? spec.payload?.constraints ?? [],
    scaffolds: spec.scaffolds ?? spec.payload?.scaffolds ?? [],
    steps: spec.steps ?? spec.payload?.steps ?? [],
    checks: spec.checks ?? spec.payload?.checks ?? [],
    derivedFrom: spec.derived_from ?? spec.payload?.derived_from ?? null,
  });

  const retired = new Set(Array.isArray(prevMeta.retired_constraint_ids) ? prevMeta.retired_constraint_ids : []);
  for (const c of payload.constraints) {
    if (retired.has(c.constraint_id)) {
      throw Error(`约束 ID ${c.constraint_id} 已被移除，不能复用于新约束`);
    }
  }
  const currentIds = payload.constraints.map((c) => c.constraint_id);
  for (const oldId of prevMeta.known_constraint_ids ?? []) {
    if (!currentIds.includes(oldId)) retired.add(oldId);
  }

  const constraintsDir = path.join(draftDir, 'payload', 'constraints');
  const scaffoldsDir = path.join(draftDir, 'payload', 'scaffolds');
  fs.mkdirSync(constraintsDir, { recursive: true });
  fs.mkdirSync(scaffoldsDir, { recursive: true });

  // 清理旧约束与骨架文件后按最新草稿写出明文
  for (const f of fs.readdirSync(constraintsDir)) {
    if (f.endsWith('.md')) fs.rmSync(path.join(constraintsDir, f), { force: true });
  }
  fs.rmSync(scaffoldsDir, { recursive: true, force: true });
  fs.mkdirSync(scaffoldsDir, { recursive: true });

  const presentation = {
    title: String(spec.presentation?.title || payload.summary || slug).trim(),
    background_md: String(spec.presentation?.background_md ?? '').trim(),
    scenarios_md: String(spec.presentation?.scenarios_md ?? '').trim(),
  };
  fs.writeFileSync(
    path.join(draftDir, 'presentation.json'),
    JSON.stringify(presentation, null, 2) + '\n',
    'utf8',
  );

  const manifest = {
    schema: SOLUTION_SCHEMA,
    solution_id: payload.solution_id,
    slug: payload.slug,
    version: payload.version,
    summary: payload.summary,
    constraint_order: currentIds,
    environment: payload.environment,
    parameters: payload.parameters,
    ...(payload.derived_from ? { derived_from: payload.derived_from } : {}),
  };
  fs.writeFileSync(
    path.join(draftDir, 'payload', 'manifest.json'),
    JSON.stringify(manifest, null, 2) + '\n',
    'utf8',
  );

  for (const c of payload.constraints) {
    fs.writeFileSync(
      path.join(constraintsDir, `${c.constraint_id}.md`),
      formatConstraintMarkdown(c),
      'utf8',
    );
  }

  const scaffoldDescriptions = {};
  for (const f of payload.scaffolds) {
    const abs = path.join(scaffoldsDir, f.path);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, f.content, 'utf8');
    if (f.description) scaffoldDescriptions[f.path] = f.description;
  }

  fs.writeFileSync(
    path.join(draftDir, 'payload', 'steps.json'),
    JSON.stringify(payload.steps, null, 2) + '\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(draftDir, 'payload', 'checks.json'),
    JSON.stringify(payload.checks, null, 2) + '\n',
    'utf8',
  );

  const payloadDigest = computePayloadDigest(payload);
  const nextMeta = {
    ...prevMeta,
    solution_id: payload.solution_id,
    slug: payload.slug,
    version: payload.version,
    known_constraint_ids: currentIds,
    retired_constraint_ids: [...retired],
    scaffold_descriptions: scaffoldDescriptions,
    source_rule_ids: spec.source_rule_ids ?? prevMeta.source_rule_ids ?? [],
    updated_at: new Date().toISOString(),
  };
  fs.writeFileSync(metaPath, JSON.stringify(nextMeta, null, 2) + '\n', 'utf8');

  if (spec.author_validation) {
    fs.writeFileSync(
      path.join(draftDir, 'author-validation.json'),
      JSON.stringify({ ...spec.author_validation, payload_digest: payloadDigest }, null, 2) + '\n',
      'utf8',
    );
  }

  return readDraft(draftDir);
}

export function readDraft(draftDir) {
  const presFile = path.join(draftDir, 'presentation.json');
  const manifestFile = path.join(draftDir, 'payload', 'manifest.json');
  if (!fs.existsSync(manifestFile)) {
    throw Error(`未找到有效的方案草稿清单：${manifestFile}`);
  }
  const rawPres = fs.existsSync(presFile) ? JSON.parse(fs.readFileSync(presFile, 'utf8')) : {};
  const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
  const metaPath = path.join(draftDir, '.draft-meta.json');
  const meta = fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : {};

  const constraintsDir = path.join(draftDir, 'payload', 'constraints');
  const constraintFiles = fs.existsSync(constraintsDir)
    ? fs
        .readdirSync(constraintsDir)
        .filter((f) => f.endsWith('.md'))
        .sort()
    : [];

  const retired = new Set(Array.isArray(meta.retired_constraint_ids) ? meta.retired_constraint_ids : []);
  const constraints = [];
  for (const file of constraintFiles) {
    const stem = path.basename(file, '.md');
    const full = path.join(constraintsDir, file);
    const parsed = parseConstraintMarkdown(fs.readFileSync(full, 'utf8'), stem);
    if (retired.has(parsed.constraint_id)) {
      throw Error(`约束 ID ${parsed.constraint_id} 在此前草稿修订中已移除，请为新约束更换新 ID`);
    }
    // 若用户直接手建了不带 frontmatter 的新 .md 文件，把生成的稳定 ID 写回文件以便后续稳定追踪
    if (stem !== parsed.constraint_id && !fs.readFileSync(full, 'utf8').includes('constraint_id:')) {
      fs.writeFileSync(full, formatConstraintMarkdown(parsed), 'utf8');
    }
    constraints.push(parsed);
  }

  const orderList = Array.isArray(manifest.constraint_order) ? manifest.constraint_order : [];
  const orderMap = new Map(orderList.map((cid, idx) => [cid, idx]));
  constraints.sort((a, b) => {
    const ia = orderMap.has(a.constraint_id) ? orderMap.get(a.constraint_id) : Number.MAX_SAFE_INTEGER;
    const ib = orderMap.has(b.constraint_id) ? orderMap.get(b.constraint_id) : Number.MAX_SAFE_INTEGER;
    if (ia !== ib) return ia - ib;
    return a.constraint_id < b.constraint_id ? -1 : a.constraint_id > b.constraint_id ? 1 : 0;
  });

  const currentIds = constraints.map((c) => c.constraint_id);
  let metaDirty = false;
  for (const oldId of meta.known_constraint_ids ?? []) {
    if (!currentIds.includes(oldId) && !retired.has(oldId)) {
      retired.add(oldId);
      metaDirty = true;
    }
  }
  if (JSON.stringify(meta.known_constraint_ids ?? []) !== JSON.stringify(currentIds)) {
    metaDirty = true;
  }

  const scaffoldsDir = path.join(draftDir, 'payload', 'scaffolds');
  const descMap = meta.scaffold_descriptions ?? {};
  const scaffolds = listFilesRecursive(scaffoldsDir).map(({ rel, full }) => ({
    path: rel,
    content: fs.readFileSync(full, 'utf8'),
    description: String(descMap[rel] ?? ''),
  }));

  const stepsFile = path.join(draftDir, 'payload', 'steps.json');
  const checksFile = path.join(draftDir, 'payload', 'checks.json');
  const steps = fs.existsSync(stepsFile) ? JSON.parse(fs.readFileSync(stepsFile, 'utf8')) : [];
  const checks = fs.existsSync(checksFile) ? JSON.parse(fs.readFileSync(checksFile, 'utf8')) : [];

  const payload = normalizePayloadObject({
    solutionId: manifest.solution_id,
    slug: manifest.slug,
    version: manifest.version || '1.0.0',
    summary: manifest.summary || '',
    environment: manifest.environment || {},
    parameters: manifest.parameters || [],
    constraints,
    scaffolds,
    steps,
    checks,
    derivedFrom: manifest.derived_from || null,
  });
  const payloadDigest = computePayloadDigest(payload);

  if (metaDirty) {
    const updatedMeta = {
      ...meta,
      solution_id: payload.solution_id,
      slug: payload.slug,
      version: payload.version,
      known_constraint_ids: currentIds,
      retired_constraint_ids: [...retired],
      updated_at: new Date().toISOString(),
    };
    fs.writeFileSync(metaPath, JSON.stringify(updatedMeta, null, 2) + '\n', 'utf8');
  }

  const presentation = {
    title: String(rawPres.title || payload.summary || payload.slug).trim(),
    background_md: String(rawPres.background_md ?? '').trim(),
    scenarios_md: String(rawPres.scenarios_md ?? '').trim(),
  };

  let authorValidation = null;
  let validationStale = false;
  const valFile = path.join(draftDir, 'author-validation.json');
  if (fs.existsSync(valFile)) {
    const rawVal = JSON.parse(fs.readFileSync(valFile, 'utf8'));
    if (rawVal && rawVal.payload_digest === payloadDigest) {
      authorValidation = {
        payload_digest: payloadDigest,
        submitted_at: rawVal.submitted_at || new Date().toISOString(),
        environment: {
          os: String(rawVal.environment?.os ?? `${os.platform()} ${os.release()}`),
          runtime: String(rawVal.environment?.runtime ?? `Node.js ${process.version}`),
          tools: Array.isArray(rawVal.environment?.tools) ? rawVal.environment.tools.map(String) : [],
          note: String(rawVal.environment?.note ?? ''),
        },
        checks: Array.isArray(rawVal.checks) ? rawVal.checks : [],
      };
    } else {
      // 载荷改动后，旧验证记录自动判定失效，绝不串版（A07）
      validationStale = true;
    }
  }

  return {
    draftDir,
    presentation,
    payload,
    payloadDigest,
    authorValidation,
    validationStale,
    meta: fs.existsSync(metaPath) ? JSON.parse(fs.readFileSync(metaPath, 'utf8')) : meta,
  };
}

export function scanDraftSecrets(draftDir) {
  const warnings = [];
  const filesToScan = [
    { rel: 'presentation.json', full: path.join(draftDir, 'presentation.json') },
    ...listFilesRecursive(path.join(draftDir, 'payload'), 'payload'),
  ];
  for (const { rel, full } of filesToScan) {
    if (!fs.existsSync(full)) continue;
    const lines = fs.readFileSync(full, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      for (const { label, re } of SECRET_PATTERNS) {
        if (re.test(line)) {
          warnings.push({
            file: rel,
            line: idx + 1,
            kind: label,
          });
          break;
        }
      }
    });
  }
  return warnings;
}

export function runDraftChecks(draftDir, { cwd, skipExecution = false, note = '' } = {}) {
  const draft = readDraft(draftDir);
  const workRoot = cwd || process.cwd();
  const checkRecords = draft.payload.checks.map((ch) => {
    if (skipExecution) {
      return {
        check_id: ch.id,
        name: ch.name,
        command: ch.command,
        executed_at: new Date().toISOString(),
        status: 'skipped',
      };
    }
    const targetCwd = path.resolve(workRoot, ch.working_dir || '.');
    const res = spawnSync(ch.command, {
      cwd: targetCwd,
      shell: true,
      encoding: 'utf8',
      timeout: 120_000,
    });
    return {
      check_id: ch.id,
      name: ch.name,
      command: ch.command,
      executed_at: new Date().toISOString(),
      status: res.status === 0 ? 'passed' : 'failed',
    };
  });

  const record = {
    payload_digest: draft.payloadDigest,
    submitted_at: new Date().toISOString(),
    environment: {
      os: `${os.platform()} ${os.release()} (${os.arch()})`,
      runtime: `Node.js ${process.version}`,
      tools: [],
      note: String(note ?? '').trim(),
    },
    checks: checkRecords,
  };
  fs.writeFileSync(
    path.join(draftDir, 'author-validation.json'),
    JSON.stringify(record, null, 2) + '\n',
    'utf8',
  );
  return record;
}
