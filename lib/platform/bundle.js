// 统一经验规则/脚手架打包与四步脚手架执行引擎（aipart-bundle/v1）。
// - rule：规则文字和关联信息，录制案例只能在交互预览后发布
// - scaffold：记录私有 GitLab 仓库地址 + 任意格式 Tag 版本 + 四类可自由编排步骤（ask / pull_gitlab / run_command / check）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { rules } from '../project/rules.js';
import { stripVTControlCharacters } from 'node:util';
import { t } from '../i18n/index.js';
import { linksFor } from './rule-versions.js';
import { redactText } from '../task/trace.js';
import { init, manifest } from '../project/project.js';
import { apply, read } from '../project/files.js';
import { packageEdit, packageFor } from '../project/packages.js';

export const BUNDLE_SCHEMA = 'aipart-bundle/v1';
export const SCAFFOLD_SCHEMA = 'aipart-scaffold/v1';
export const PUSH_PATH = '/api/v1/packs/push';

function interpolateVars(input, vars) {
  return String(input ?? '').replace(/\{\{\s*([\w.-]+)\s*\}\}/g, (_, key) =>
    Object.prototype.hasOwnProperty.call(vars, key) ? String(vars[key]) : `{{${key}}}`,
  );
}

function readJsonSafe(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

// 详情页默认只发布规则 ID 和文字，录制案例由上传入口单独附加。
export function ruleTextBundle(rule, { kind, slug, ruleId }) {
  const text = (value) => stripVTControlCharacters(redactText(value)).split('\n')
    .map((line) => line.replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ')).join('\n');
  const title = text(rule.title);
  const content = text(rule.content);
  const sections = [['exceptions', rule.exceptions], ['decisions', rule.decisions]];
  if (kind === 'exp') sections.push(['implementation', rule.landed?.summary], ['verify', rule.landed?.verify]);
  const guide = [`# ${title}`, content, ...sections.filter(([, value]) => value)
    .map(([label, value]) => t(`cli.rule.${label}`, { text: text(value) }))].join('\n\n');
  return {
    schema: BUNDLE_SCHEMA, kind, slug, name: title, summary: content.slice(0, 240),
    scaffold_keyword: '', projects: [], guide_md: guide,
    trace: { rule_id: ruleId }, changes: [], files: [], stacks: [], steps: [], renames: [],
  };
}

export function selectRule(root, selector) {
  const list = rules(root);
  const picked = selector
    ? list.find((item) => item.id === selector || String(item.no) === String(selector) || item.title === selector)
    : list.find((item) => item.status === 'landed') ?? list[0];
  if (!picked) throw Error('未找到可推送的规则，请先在项目内落地至少一条规则或检查序号/ID');

  return picked;
}

export function buildRuleBundle(root, selector, { scaffoldKeyword = '', projects = [] } = {}) {
  const picked = selectRule(root, selector);
  return {
    ...ruleTextBundle(picked, { kind: 'rule', ruleId: picked.id }),
    preserve_examples: true,
    scaffold_keyword: scaffoldKeyword.trim(),
    projects: projects.filter(Boolean),
  };
}

export function buildScaffoldBundle(root, { repoUrl, slug, name, summary, projects = [], configPath } = {}) {
  const cfgFile = configPath ? path.resolve(root, configPath) : path.join(root, 'aipart-scaffold.json');
  const cfg = fs.existsSync(cfgFile) ? readJsonSafe(cfgFile) : null;
  const effectiveRepo = repoUrl || cfg?.gitlab_repo || '';
  if (!effectiveRepo) throw Error('请通过 --repo 指定脚手架所在的 GitLab 仓库地址，或在 aipart-scaffold.json 中声明 gitlab_repo');

  const derivedSlug =
    slug ||
    cfg?.slug ||
    path
      .basename(effectiveRepo, '.git')
      .toLowerCase()
      .replace(/[^\w-]/g, '-')
      .slice(0, 64);

  const defaultSteps = [
    {
      no: 1,
      type: 'ask',
      name: '向用户提问收集工程参数',
      detail: '收集项目名等变量并注入后续步骤。',
      questions: [{ key: 'project_name', label: '项目名称', kind: 'text', placeholder: 'my-app', required: true }],
    },
    {
      no: 2,
      type: 'pull_gitlab',
      name: '按选定 Tag 拉取 GitLab 脚手架源码',
      detail: '未指定 Tag 时默认拉取最新 Tag。',
      repo: effectiveRepo,
    },
    {
      no: 3,
      type: 'run_command',
      name: '执行初始化命令并生成 aipart 文档体系',
      detail: '完成项目初始化并写入 AGENTS.md、docs/DEVELOPMENT.md 与 .aipart。',
      commands: [],
    },
    {
      no: 4,
      type: 'check',
      name: '执行字段与自定义检查工具',
      detail: '验证关键配置与 .aipart 就位。',
      checks: [{ kind: 'file_exists', path: '.aipart' }, { kind: 'file_exists', path: 'AGENTS.md' }],
    },
  ];

  return {
    schema: BUNDLE_SCHEMA,
    kind: 'scaffold',
    slug: derivedSlug,
    name: name || cfg?.name || derivedSlug,
    summary: summary || cfg?.summary || `托管于 GitLab（${effectiveRepo}）的脚手架，支持任意 Tag 与四步落地检查。`,
    version: cfg?.version || 'latest',
    scaffold_keyword: derivedSlug,
    gitlab_repo_url: effectiveRepo,
    projects: projects.length ? projects : (cfg?.projects ?? []),
    stacks: cfg?.stacks ?? [],
    guide_md: cfg?.guide_md || `# ${derivedSlug} 脚手架说明\n\n源码维护于 ${effectiveRepo}，按 Git Tag 同步版本。`,
    trace: {},
    changes: [],
    renames: cfg?.renames ?? [],
    steps: Array.isArray(cfg?.steps) && cfg.steps.length ? cfg.steps : defaultSteps,
    files: fs.existsSync(path.join(root, 'AGENTS.md'))
      ? [{ path: 'AGENTS.md', content: redactText(fs.readFileSync(path.join(root, 'AGENTS.md'), 'utf8').slice(0, 4000)) }]
      : [],
  };
}

function getNestedField(obj, dotPath) {
  return String(dotPath || '')
    .split('.')
    .filter(Boolean)
    .reduce((acc, part) => (acc && typeof acc === 'object' ? acc[part] : undefined), obj);
}

export function runScaffoldChecks(targetDir, checks = [], vars = {}) {
  const results = [];
  for (const item of checks) {
    if (typeof item === 'string') {
      const exists = fs.existsSync(path.join(targetDir, interpolateVars(item, vars)));
      results.push({ check: item, ok: exists, detail: exists ? '存在' : '缺失' });
      continue;
    }
    const kind = item?.kind ?? 'file_exists';
    if (kind === 'file_exists') {
      const rel = interpolateVars(item.path, vars);
      const ok = Boolean(rel) && fs.existsSync(path.join(targetDir, rel));
      results.push({ check: `file_exists:${rel}`, ok, detail: ok ? '存在' : '缺失' });
    } else if (kind === 'json_field') {
      const rel = interpolateVars(item.path, vars);
      const expected = interpolateVars(item.equals, vars);
      const data = readJsonSafe(path.join(targetDir, rel));
      const actual = data ? getNestedField(data, item.field) : undefined;
      const ok = String(actual ?? '') === String(expected);
      results.push({
        check: `json_field:${rel}#${item.field}`,
        ok,
        detail: ok ? `匹配 ${expected}` : `期望 ${expected}，实际 ${String(actual ?? '')}`,
      });
    } else if (kind === 'file_not_contains' || kind === 'file_contains') {
      const rel = interpolateVars(item.path, vars);
      const needle = interpolateVars(item.text, vars);
      const full = path.join(targetDir, rel);
      const content = fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
      const has = content.includes(needle);
      const ok = kind === 'file_contains' ? has : !has;
      results.push({
        check: `${kind}:${rel}`,
        ok,
        detail: ok ? '通过' : kind === 'file_contains' ? `未包含 ${needle}` : `仍残留 ${needle}`,
      });
    } else if (kind === 'custom_command') {
      const cmd = interpolateVars(item.command, vars);
      const res = spawnSync(cmd, { cwd: targetDir, shell: true, encoding: 'utf8' });
      const ok = res.status === 0;
      results.push({
        check: `custom_command:${cmd}`,
        ok,
        detail: ok ? '退出码 0' : (res.stderr || res.stdout || `退出码 ${res.status}`).trim().slice(0, 200),
      });
    }
  }
  return { ok: results.every((r) => r.ok), results };
}

function scaffoldSteps(scaffold, { targetDir, tag, answers = {}, skipClone = false, ai = 'claude', instance = '' } = {}) {
  const vars = { ...answers };
  const logs = [];
  const steps = Array.isArray(scaffold?.steps) ? scaffold.steps : [];

  for (const step of steps) {
    if (step.type === 'ask') {
      logs.push({ step: step.no, type: 'ask', ok: true, detail: `已注入变量：${Object.keys(vars).join(', ') || '无'}` });
    } else if (step.type === 'pull_gitlab') {
      if (skipClone) {
        logs.push({ step: step.no, type: 'pull_gitlab', ok: true, detail: '已跳过远端克隆（测试/本地模式）' });
        continue;
      }
      const repo = step.repo || scaffold.gitlab_repo_url;
      if (!repo) throw Error('脚手架未配置 GitLab 仓库地址');
      const args = ['clone', '--depth', '1'];
      if (tag) args.push('--branch', tag);
      args.push(repo, targetDir);
      const res = spawnSync('git', args, { encoding: 'utf8' });
      if (res.status !== 0) throw Error(`拉取 GitLab 仓库失败：${(res.stderr || res.stdout).trim()}`);
      fs.rmSync(path.join(targetDir, '.git'), { recursive: true, force: true });
      logs.push({ step: step.no, type: 'pull_gitlab', ok: true, detail: `已拉取 ${repo}${tag ? ' @ ' + tag : ' (默认最新)'}` });
    } else if (step.type === 'run_command') {
      fs.mkdirSync(targetDir, { recursive: true });
      for (const rawCmd of step.commands ?? []) {
        const cmd = interpolateVars(rawCmd, vars);
        const res = spawnSync(cmd, { cwd: targetDir, shell: true, encoding: 'utf8' });
        if (res.status !== 0) throw Error(`执行命令失败（${cmd}）：${(res.stderr || res.stdout).trim()}`);
        logs.push({ step: step.no, type: 'run_command', ok: true, detail: cmd });
      }
      // 自动补齐 aipart 文档体系与 .aipart 数据库
      if (!fs.existsSync(path.join(targetDir, '.aipart'))) {
        const edits = init(targetDir, ai, true);
        apply(targetDir, edits);
      }
      apply(targetDir, [packageEdit(targetDir, scaffold, { instance, status: 'pending', version: tag ?? scaffold.version ?? 'latest' })]);
    } else if (step.type === 'check') {
      const checkRes = runScaffoldChecks(targetDir, step.checks ?? [], vars);
      logs.push({ step: step.no, type: 'check', ok: checkRes.ok, detail: checkRes.results });
      if (!checkRes.ok) {
        const failed = checkRes.results.filter((r) => !r.ok).map((r) => `${r.check}: ${r.detail}`).join('；');
        throw Error(`脚手架检查未通过：${failed}`);
      }
    }
  }
  return { ok: true, targetDir, logs };
}

export function executeScaffoldSteps(scaffold, options = {}) {
  const pack = { ...scaffold, id: scaffold.id ?? scaffold.slug, kind: 'scaffold' };
  if (typeof pack.id !== 'string' || !/^[\w-]{1,64}$/.test(pack.id)) throw Error('脚手架缺少有效的 ID');
  const root = path.resolve(options.targetDir);
  fs.mkdirSync(root, { recursive: true });
  const instance = options.instance ?? '';
  const version = options.tag ?? pack.version ?? 'latest';
  if (read(root, manifest) !== null) apply(root, [packageEdit(root, pack, { instance, version, status: 'pending' })]);
  try {
    const result = scaffoldSteps(pack, { ...options, targetDir: root });
    if (read(root, manifest) === null) apply(root, init(root, options.ai ?? 'claude', true));
    apply(root, [packageEdit(root, pack, { instance, version, status: 'landed' })]);
    return result;
  } catch (error) {
    if (read(root, manifest) !== null) apply(root, [packageEdit(root, pack, { instance, version, status: 'failed', error: error.message })]);
    throw error;
  }
}

export function sanitizePackId(raw) {
  const cleaned = String(raw || 'pack')
    .trim()
    .replace(/[^\w-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return cleaned || 'pack';
}

function safeRelPath(raw, fallback) {
  const norm = path.posix
    .normalize(String(raw || fallback).replace(/\\/g, '/'))
    .replace(/^\/+/, '');
  if (!norm || norm.startsWith('..') || norm.includes('/../')) return fallback;
  return norm;
}

/**
 * 将从 Platform 拉取的经验规则包或脚手架包完整解包落盘到 `<root>/.aipart-packs/<id>/`，
 * 包含 manifest.json、GUIDE.md（给本地 LLM 的老员工指引）、trace.json（对话与决策链）、
 * changes/*.diff（真实改动补丁）与 snippets/*（脱敏案例代码）。
 */
export function materializePackBundle(root, pack) {
  if (!pack || typeof pack !== 'object') throw Error('无效的经验包数据');
  const safeId = sanitizePackId(pack.id || pack.slug || pack.name);
  const packRelDir = `.aipart-packs/${safeId}`;
  const packDir = path.join(root, packRelDir);
  fs.mkdirSync(packDir, { recursive: true });

  const writtenFiles = [];
  const writeRel = (relInsidePack, content) => {
    const cleanRel = safeRelPath(relInsidePack, 'item.txt');
    const abs = path.join(packDir, cleanRel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
    writtenFiles.push(`${packRelDir}/${cleanRel}`);
  };

  const manifestData = {
    schema: BUNDLE_SCHEMA,
    id: pack.id || safeId,
    kind: pack.kind || 'rule',
    name: pack.name || safeId,
    summary: pack.summary || '',
    version: pack.version || '1.0.0',
    projects: pack.projects ?? [],
    stacks: pack.stacks ?? [],
    scaffold_keyword: pack.scaffold_keyword || '',
    gitlab_repo_url: pack.gitlab_repo_url || '',
    gitlab_tags: pack.gitlab_tags ?? [],
    pulled_at: new Date().toISOString(),
  };
  writeRel('manifest.json', JSON.stringify(manifestData, null, 2) + '\n');

  const decisions = Array.isArray(pack.trace?.decisions) ? pack.trace.decisions : [];
  const decisionSection = decisions.length
    ? [
        '',
        '## 历史对话决策记录（供本地 LLM 理解取舍背景）',
        ...decisions.map(
          (d, idx) =>
            `- 决策 ${d.id || idx + 1}：${d.choice}${d.rejected ? `（未采纳：${d.rejected}）` : ''}${d.reason ? ` — 原因：${d.reason}` : ''}`,
        ),
      ].join('\n')
    : '';

  const guideContent = [
    pack.guide_md || `# ${pack.name || safeId}\n\n${pack.summary || ''}`,
    decisionSection,
    '',
    '## 本地参考文件索引',
    `- 对话与操作轨迹：\`${packRelDir}/trace.json\``,
    `- 代码改动 Diff：\`${packRelDir}/changes/\``,
    `- 案例代码片段：\`${packRelDir}/snippets/\``,
  ]
    .filter(Boolean)
    .join('\n');
  writeRel('GUIDE.md', guideContent.trim() + '\n');

  if (pack.trace && Object.keys(pack.trace).length > 0) {
    writeRel('trace.json', JSON.stringify(pack.trace, null, 2) + '\n');
  }

  const changes = Array.isArray(pack.changes) ? pack.changes : [];
  changes.forEach((ch, idx) => {
    const patchText = ch.diff || ch.patch || ch.content || JSON.stringify(ch, null, 2);
    const baseName = path.posix.basename(String(ch.target || ch.location || ch.path || `change-${idx + 1}`));
    writeRel(`changes/${String(idx + 1).padStart(2, '0')}-${baseName}.diff`, String(patchText).trim() + '\n');
  });

  const files = Array.isArray(pack.files) ? pack.files : [];
  files.forEach((f, idx) => {
    const rel = safeRelPath(f.path, `file-${idx + 1}.txt`);
    writeRel(`snippets/${rel}`, String(f.content ?? ''));
  });

  if (pack.kind === 'scaffold') {
    writeRel(
      'aipart-scaffold.json',
      JSON.stringify(
        {
          schema: SCAFFOLD_SCHEMA,
          id: pack.id || safeId,
          name: pack.name || safeId,
          gitlab_repo: pack.gitlab_repo_url || '',
          gitlab_tags: pack.gitlab_tags ?? [],
          renames: pack.renames ?? [],
          steps: pack.steps ?? [],
        },
        null,
        2,
      ) + '\n',
    );
  }

  return {
    safeId,
    packRelDir,
    guideRelPath: `${packRelDir}/GUIDE.md`,
    writtenFiles,
  };
}

// 旧版详情页发布的规则和经验具有同一哈希，只有类别前缀不同。
const canonicalId = (id) => String(id).replace(/^exp-([a-f0-9]{32})$/, 'rule-$1');
const validId = (id) => typeof id === 'string' && /^[\w-]{1,64}$/.test(id);

// 旧版只写入 GUIDE.md 就标记为已落地。仅识别未改动的占位记录，不能仅凭同名删除。
export function originalForLegacyImport(rule, local) {
  if (!/^(?:exp|rule)-[a-f0-9]{32}$/.test(rule.id) || rule.status !== 'landed') return;
  const guide = `.aipart-packs/${rule.id}/GUIDE.md`;
  if (rule.landed?.files.length !== 1 || rule.landed.files[0] !== guide || rule.landed.verify ||
      !rule.landed.summary.startsWith('已从 aipart Platform 注入老员工经验包（') ||
      !rule.landed.summary.endsWith(`，指引位于 ${guide}`)) return;
  const suffix = `\n请结合 ${guide} 中的实战对话决策、真实 Diff 与案例代码按当前项目结构灵活落地（尊重项目唯一性，不做生硬路径套用）。`;
  return local.find((item) => item.id !== rule.id && item.enabled && item.status === 'landed' &&
    item.title === rule.title && item.scope === rule.scope && item.content + suffix === rule.content &&
    item.landed?.files.some((file) => !file.startsWith('.aipart-packs/')));
}

function prepareRuleImport(root, pack, instance) {
  if (read(root, manifest) === null) throw Error('请先在目标项目完成 aipart init，再发送规则');
  const packId = pack.id ?? pack.slug;
  const ruleId = pack.trace?.rule_id ?? pack.rule_id ?? packId;
  if (!validId(packId) || !validId(ruleId)) throw Error('规则包缺少有效的规则 ID');
  const text = (value) => typeof value === 'string' ? value.trim().replaceAll('\r\n', '\n') : '';
  const title = text(pack.name);
  const guide = text(pack.guide_md);
  const summary = text(pack.summary);
  const heading = `# ${title}\n\n`;
  const body = guide.startsWith(heading) ? guide.slice(heading.length) : guide;
  const content = body.split(/\n\n(?:决定|例外|实现|验证|Decisions|Exceptions|Implementation|Verify) · /, 1)[0] || summary;
  const description = [title, summary && !body.includes(summary) ? summary : '', body].filter(Boolean).join('\n\n');
  const request = { ruleId, packId, title, content, description, pack, instance };
  const duplicate = existingImport(root, request);
  if (duplicate) return duplicate;
  if (!title || !content) throw Error('规则包缺少标题或正文');
  if (description.length > 32000) throw Error('规则内容过长，请精简后重试');
  return request;
}

export function existingImport(root, request) {
  const { ruleId, packId, title, content, instance, pack } = request;
  const hasRuleId = Boolean(pack?.trace?.rule_id || pack?.rule_id);
  const ids = [packId, ruleId];
  const local = rules(root);
  let existing = local.find((rule) => rule.id === ruleId) ?? local.find((rule) =>
    [rule.id, ...(rule.sourceIds ?? [])].some((id) => ids.includes(id) ||
      (!hasRuleId && canonicalId(id) === canonicalId(packId))));
  if (!existing && instance) existing = local.find((rule) => linksFor(root, instance, rule.id)
    .some((link) => link.id === packId || link.ruleId === ruleId));
  // 旧包没有原始 ID。摘要可能已截断，需要核对完整正文，不能仅凭名称去重。
  if (!existing && !hasRuleId && title) existing = local.find((rule) =>
    title === rule.title && content === rule.content.replaceAll('\r\n', '\n'));
  if (existing) {
    const entry = packageFor(root, instance, packId);
    if (entry?.localRuleId === existing.id && entry.status !== 'landed' && existing.status !== 'landed') {
      request.target = existing;
      return null;
    }
    return {
      ok: true, duplicate: true, id: existing.id, status: existing.status,
      message: `本机已有第 ${existing.no} 条规则，未重复新增`,
    };
  }
  return null;
}

// 规则交给终端确认设计后登记，再按 AI 落地回执更新状态。
export function applyPulledPack(
  root,
  pack,
  { targetDir, tag, answers = {}, skipClone = false, ai = 'claude', onRule, instance } = {},
) {
  if (!pack || typeof pack !== 'object') throw Error('无效的平台包内容');
  const kind = pack.kind || 'rule';
  pack = { ...pack, kind };

  if (kind === 'scaffold') {
    if (!validId(pack.id ?? pack.slug)) throw Error('脚手架缺少有效的 ID');
    const dest = path.resolve(targetDir || root);
    fs.mkdirSync(dest, { recursive: true });
    const effectiveTag = tag || pack.gitlab_tags?.[0]?.name || undefined;
    const vars = {
      project_name: path.basename(dest),
      app_title: path.basename(dest),
      ...answers,
    };
    if (skipClone) {
      const unpacked = materializePackBundle(dest, pack);
      for (const f of pack.files ?? []) {
        const stripped = String(f.path || '').replace(/^sample\//, '');
        const clean = safeRelPath(stripped, '');
        if (!clean) continue;
        const full = path.join(dest, clean);
        if (!fs.existsSync(full)) {
          fs.mkdirSync(path.dirname(full), { recursive: true });
          fs.writeFileSync(full, interpolateVars(f.content ?? '', vars), 'utf8');
        }
      }
      if (!fs.existsSync(path.join(dest, '.aipart'))) {
        apply(dest, init(dest, ai, true));
      }
      apply(dest, [packageEdit(dest, pack, { instance, version: effectiveTag ?? pack.version ?? 'local-sample', status: 'landed' })]);
      return {
        ok: true,
        kind: 'scaffold',
        id: pack.id,
        targetDir: dest,
        tag: effectiveTag || 'local-sample',
        guidePath: unpacked.guideRelPath,
        writtenFiles: unpacked.writtenFiles,
      };
    }

    const execRes = executeScaffoldSteps(pack, {
      targetDir: dest,
      tag: effectiveTag,
      answers: vars,
      skipClone: false,
      ai,
      instance,
    });
    const unpacked = materializePackBundle(dest, pack);
    return {
      ok: true,
      kind: 'scaffold',
      id: pack.id,
      targetDir: dest,
      tag: effectiveTag || 'latest',
      logs: execRes.logs,
      guidePath: unpacked.guideRelPath,
      writtenFiles: unpacked.writtenFiles,
    };
  }

  if (!['rule', 'exp'].includes(kind)) throw Error('不支持的包类型');
  const request = prepareRuleImport(targetDir || root, pack, instance);
  if (request.duplicate) return request;
  if (!onRule) throw Error('请打开目标项目的 aipart 交互终端，再发送规则');
  return onRule(request);
}
