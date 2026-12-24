// 统一经验规则/脚手架打包与四步脚手架执行引擎（aipart-bundle/v1）。
// - rule：收集 .aipart 中已落地规则 + 本机录制对话/AI操作轨迹 + Unified Diff + 脱敏案例 + 关联脚手架关键词
// - scaffold：记录私有 GitLab 仓库地址 + 任意格式 Tag 版本 + 四类可自由编排步骤（ask / pull_gitlab / run_command / check）
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { rules } from '../project/rules.js';
import { readTraceSafe } from './trace-reader.js';
import { redactText } from '../task/trace.js';
import { init } from '../project/project.js';
import { apply } from '../project/files.js';

export const BUNDLE_SCHEMA = 'aipart-bundle/v1';
export const SCAFFOLD_SCHEMA = 'aipart-scaffold/v1';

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
    schema: BUNDLE_SCHEMA,
    kind: 'rule',
    slug: picked.id.toLowerCase().replace(/[^\w-]/g, '-').slice(0, 64),
    name: picked.title,
    summary: picked.content.slice(0, 240),
    version,
    scaffold_keyword: scaffoldKeyword.trim(),
    projects: projects.filter(Boolean),
    guide_md: guideMd,
    trace: {
      conversation: trace?.conversation ?? [],
      model: trace?.model ?? '',
      ai: trace?.ai ?? '',
      summary: trace?.summary || picked.landed?.summary || '',
    },
    changes,
    files: caseFiles,
    stacks: [],
    steps: [],
    renames: [],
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
