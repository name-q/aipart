// 统一经验规则/脚手架打包与四步脚手架执行引擎（aipart-bundle/v1）。
// - rule：收集 .aipart 中已落地规则 + 本机录制对话/AI操作轨迹 + Unified Diff + 脱敏案例 + 关联脚手架关键词
// - scaffold：记录私有 GitLab 仓库地址 + 任意格式 Tag 版本 + 四类可自由编排步骤（ask / pull_gitlab / run_command / check）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { rules, saveRule } from '../project/rules.js';
import { readTraceSafe } from './trace-reader.js';
import { redactText } from '../task/trace.js';
import { init, manifest } from '../project/project.js';
import { apply, read } from '../project/files.js';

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

function readCaseSnippets(root, files = []) {
  const out = [];
  for (const rel of files.slice(0, 4)) {
    const full = path.join(root, rel);
    if (!fs.existsSync(full) || !fs.statSync(full).isFile()) continue;
    const raw = fs.readFileSync(full, 'utf8').slice(0, 3500);
    out.push({ path: rel, content: redactText(raw) });
  }
  return out;
}

// 详情页只发布用户预览过的文字，不从工作区或最近一次任务补充上下文。
export function ruleTextBundle({ kind, slug, title, content, guide }) {
  return {
    schema: BUNDLE_SCHEMA, kind, slug, name: title, summary: content.slice(0, 240),
    version: '1.0.0', scaffold_keyword: '', projects: [], guide_md: guide,
    trace: {}, changes: [], files: [], stacks: [], steps: [], renames: [],
  };
}

export function buildRuleBundle(root, selector, { scaffoldKeyword = '', projects = [], version = '1.0.0' } = {}) {
  const list = rules(root);
  const picked = selector
    ? list.find((item) => item.id === selector || String(item.no) === String(selector) || item.title === selector)
    : list.find((item) => item.status === 'landed') ?? list[0];
  if (!picked) throw Error('未找到可推送的规则，请先在项目内落地至少一条规则或检查序号/ID');

  const trace = readTraceSafe(root, picked.id);
  const landedFiles = picked.landed?.files ?? [];
  const caseFiles = readCaseSnippets(root, landedFiles);
  const changes = (trace?.diffs ?? []).map((d, i) => ({
    path: `changes/${String(i + 1).padStart(2, '0')}-${path.basename(d.path)}.diff`,
    target: d.path,
    summary: picked.landed?.summary || `变更文件 ${d.path}`,
    diff: d.diff,
  }));

  const guideMd = [
    `# 给消费方 LLM 的落地指引：${picked.title}`,
    '',
    '## 规则意图',
    picked.content,
    '',
    picked.exceptions ? `## 例外与边界\n${picked.exceptions}\n` : '',
    picked.decisions ? `## 决策背景\n${picked.decisions}\n` : '',
    '## 适配原则',
    '1. 先在目标仓库探测真实目录结构与既有封装，不要生搬硬套案例文件路径。',
    '2. 结合下方对话决策与真实 Diff 完成适配，保持项目原有风格。',
    '3. 落地完成后同步写入目标仓库根目录 `.aipart`（SQLite `entries` 表）与 `docs/DEVELOPMENT.md`。',
  ]
    .filter(Boolean)
    .join('\n');

  return {
    ...ruleTextBundle({
      kind: 'rule', slug: picked.id.toLowerCase().replace(/[^\w-]/g, '-').slice(0, 64),
      title: picked.title, content: picked.content, guide: guideMd,
    }),
    version,
    scaffold_keyword: scaffoldKeyword.trim(),
    projects: projects.filter(Boolean),
    trace: {
      conversation: trace?.conversation ?? [],
      model: trace?.model ?? '',
      ai: trace?.ai ?? '',
      summary: trace?.summary || picked.landed?.summary || '',
    },
    changes,
    files: caseFiles,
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

export function executeScaffoldSteps(scaffold, { targetDir, tag, answers = {}, skipClone = false, ai = 'claude' } = {}) {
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

/**
 * 将从 Platform 拉取的经验规则或脚手架真正应用到本地工程：
 * - 经验规则（rule / exp）：解包至 `.aipart-packs/<id>/`，自动初始化（若尚未 init）并写入 `.aipart` SQLite 规则表，
 *   让本机 aipart 与用户的任意本地 LLM 直接拥有完整「老员工对话决策 + Diff + 案例」上下文。
 * - 脚手架（scaffold）：按选定 Tag（默认最新 Tag）在目标目录执行四步落地（支持 `--local` 离线用内置样例初始化并校验）。
 */
export function applyPulledPack(
  root,
  pack,
  { targetDir, tag, answers = {}, skipClone = false, ai = 'claude' } = {},
) {
  if (!pack || typeof pack !== 'object') throw Error('无效的平台包内容');
  const kind = pack.kind || 'rule';

  if (kind === 'scaffold') {
    const dest = path.resolve(targetDir || root);
    fs.mkdirSync(dest, { recursive: true });
    const effectiveTag = tag || pack.gitlab_tags?.[0]?.name || undefined;
    const vars = {
      project_name: path.basename(dest),
      app_title: path.basename(dest),
      ...answers,
    };
    const unpacked = materializePackBundle(dest, pack);

    if (skipClone) {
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
    });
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

  // 经验规则 / 经验复盘：初始化 .aipart（若未初始化），解包老员工上下文并登记进 .aipart SQLite
  if (read(root, manifest) === null) {
    apply(root, init(root, ai, true));
  }
  const unpacked = materializePackBundle(root, pack);
  const existing = rules(root).find((r) => r.id === unpacked.safeId);
  const decisionsText = Array.isArray(pack.trace?.decisions)
    ? pack.trace.decisions
        .map((d) => `${d.choice}${d.reason ? '（' + d.reason + '）' : ''}`)
        .join('；')
        .slice(0, 1800)
    : '';
  const contentText = [
    pack.summary || pack.name || unpacked.safeId,
    `请结合 ${unpacked.guideRelPath} 中的实战对话决策、真实 Diff 与案例代码按当前项目结构灵活落地（尊重项目唯一性，不做生硬路径套用）。`,
  ]
    .filter(Boolean)
    .join('\n')
    .slice(0, 1900);

  const nextRule = {
    id: unpacked.safeId,
    title: String(pack.name || unpacked.safeId).slice(0, 200),
    content: contentText,
    exceptions: '',
    decisions: decisionsText,
    scope: '.',
    enabled: true,
    stages: { code: 'warn' },
    landed: {
      summary: `已从 aipart Platform 注入老员工经验包（${pack.version || '1.0.0'}），指引位于 ${unpacked.guideRelPath}`,
      files: [unpacked.guideRelPath],
      verify: '',
    },
    status: 'landed',
  };
  apply(root, [saveRule(root, nextRule, existing)]);

  return {
    ok: true,
    kind,
    id: unpacked.safeId,
    targetDir: root,
    guidePath: unpacked.guideRelPath,
    writtenFiles: unpacked.writtenFiles,
  };
}
