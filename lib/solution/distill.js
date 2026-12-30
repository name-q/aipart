// 本地蒸馏引擎（aipart distill）：
// - 选择本机明确范围内的任务记录、项目规则与可选当前 Git 变更作为提炼素材。
// - 复用当前仓库已配置的同一个 LLM（纯文本只读调用，绝不擅自运行项目命令，绝不自动上传）。
// - 生成独立明文草稿目录，重复蒸馏同一草稿沿用稳定 solution_id 与 constraint_id。
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { anthropicTurn } from '../ai/anthropic-client.js';
import { apiTurn, isApiClient } from '../ai/api-client.js';
import { claudeGateway } from '../ai/claude-connection.js';
import { runHeadless } from '../ai/claude-headless.js';
import { rules, snapshot } from '../project/rules.js';
import { read } from '../project/files.js';
import { manifest } from '../project/project.js';
import { readRuleTrace, redactText, tracesDir } from '../task/trace.js';
import {
  draftsRoot,
  newConstraintId,
  newSolutionId,
  readDraft,
  scanDraftSecrets,
  slugify,
  validStableId,
  writeDraft,
} from './draft.js';

function detectProjectStacks(root) {
  const stacks = new Set();
  const pkgPath = path.join(root, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const deps = { ...pkg.dependencies, ...pkg.devDependencies };
      for (const name of ['typescript', 'react', 'next', 'vue', 'vite', 'eslint', 'vitest', 'prisma']) {
        if (deps[name]) stacks.add(name);
      }
      stacks.add('nodejs');
    } catch {}
  }
  if (fs.existsSync(path.join(root, 'Cargo.toml'))) stacks.add('rust');
  if (fs.existsSync(path.join(root, 'go.mod'))) stacks.add('go');
  if (fs.existsSync(path.join(root, 'pyproject.toml')) || fs.existsSync(path.join(root, 'requirements.txt'))) {
    stacks.add('python');
  }
  return [...stacks];
}

function readGitWorkingDiff(root) {
  try {
    const out = execFileSync('git', ['diff', 'HEAD', '--unified=2'], {
      cwd: root,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 512 * 1024,
    });
    return redactText(out).slice(0, 8000);
  } catch {
    return '';
  }
}

export function collectDistillMaterial(root, { selector, includeGit = false } = {}) {
  const hasProject = read(root, manifest) !== null;
  const allRules = hasProject ? rules(root) : [];
  let selectedRules = [];
  if (selector) {
    const picked = allRules.find(
      (r) => r.id === selector || String(r.no) === String(selector) || r.title === selector,
    );
    if (!picked) throw Error(`未找到指定的本地规则：${selector}`);
    selectedRules = [picked];
  } else if (allRules.length) {
    selectedRules = allRules.filter((r) => r.enabled);
  }

  const traces = [];
  if (selectedRules.length) {
    for (const r of selectedRules) {
      const tr = readRuleTrace(root, r.id);
      if (tr) traces.push({ ruleId: r.id, summary: tr.summary, conversation: tr.conversation, diffs: tr.diffs });
    }
  } else {
    const latestPath = path.join(tracesDir(root), 'latest.json');
    if (fs.existsSync(latestPath)) {
      try {
        const tr = JSON.parse(fs.readFileSync(latestPath, 'utf8'));
        traces.push({ ruleId: null, summary: tr.summary, conversation: tr.conversation, diffs: tr.diffs });
      } catch {}
    }
  }

  const gitDiff = includeGit ? readGitWorkingDiff(root) : '';
  if (!selectedRules.length && !traces.length && !gitDiff.trim()) {
    throw Error('未找到可用于蒸馏的本地规则、任务记录或指定的 Git 变更素材');
  }

  return {
    stacks: detectProjectStacks(root),
    rules: selectedRules.map((r) => ({
      id: r.id,
      title: redactText(r.title),
      content: redactText(r.content),
      decisions: redactText(r.decisions || ''),
      exceptions: redactText(r.exceptions || ''),
      scope: r.scope || '.',
      landed: r.landed
        ? {
            summary: redactText(r.landed.summary || ''),
            verify: redactText(r.landed.verify || ''),
            files: r.landed.files || [],
          }
        : null,
    })),
    traces,
    gitDiff,
  };
}

function buildDistillPrompt(material, existingDraft) {
  const existingHint = existingDraft
    ? [
        '当前正在更新已有草稿，请对语义相同的约束保持原 constraint_id 不变，新增独立约束才创建新 constraint_id，且绝不可使用已废弃 ID：',
        JSON.stringify(
          {
            solution_id: existingDraft.payload.solution_id,
            slug: existingDraft.payload.slug,
            existing_constraints: existingDraft.payload.constraints.map((c) => ({
              constraint_id: c.constraint_id,
              title: c.title,
            })),
            retired_constraint_ids: existingDraft.meta?.retired_constraint_ids ?? [],
          },
          null,
          2,
        ),
      ].join('\n')
    : '首次生成草稿。';

  return [
    '请将以下本地开发任务与工程规则提炼为一份通用的可复用工程解决方案草稿（JSON）。',
    '严格要求：',
    '1. 去除具体公司业务名称、内部域名、私有路径与敏感凭据，抽象为通用工程表述或参数。',
    '2. 不要编造不存在的纠正轮次、Git 提交或已通过的测试结果。',
    '3. 每条约束必须同时给出清晰的 why（曾遇到的问题或失败原因）与 what（明确必须做什么、禁止做什么及例外）。',
    '4. 只输出一个合法的 JSON 对象，不要附加额外解释文字，JSON 结构如下：',
    JSON.stringify(
      {
        slug: 'english-kebab-slug',
        presentation: {
          title: '简洁明确的工程问题方案标题',
          background_md: '给人阅读的问题背景说明',
          scenarios_md: '适用场景说明',
        },
        summary: '两句话说明解决什么工程问题与核心思路',
        environment: {
          stacks: ['typescript'],
          runtime: '',
          notes: '',
        },
        parameters: [],
        constraints: [
          {
            constraint_id: 'c-example',
            title: '约束标题',
            why: '踩坑原因与失败条件',
            what: '明确执行边界与禁止项',
            scope: '.',
            trigger: '适用文件或修改场景',
            requires_scaffold: false,
            requires_scaffold_reason: '',
            check_ids: [],
          },
        ],
        scaffolds: [],
        steps: [],
        checks: [],
      },
      null,
      2,
    ),
    '',
    existingHint,
    '',
    '可用本地素材：',
    JSON.stringify(material, null, 2),
  ].join('\n');
}

function extractJsonObject(rawText) {
  const text = String(rawText ?? '').trim();
  const fenced = text.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : text.match(/\{[\s\S]*\}/)?.[0];
  if (!candidate) throw Error('模型未返回有效的方案草稿 JSON');
  return JSON.parse(candidate);
}

async function invokeConfiguredLlm(root, { ai, model, prompt }) {
  const chosenAi = ai ?? (read(root, manifest) !== null ? snapshot(root).ai : null);
  if (!chosenAi) throw Error('当前仓库尚未配置 AI 工具，请先运行 `aipart init` 或通过 `--ai` 指定');
  const turns = [
    {
      role: 'system',
      content: '你是严谨的工程解决方案提炼助手，只输出符合协议的 JSON，不运行任何外部工具。',
    },
    { role: 'user', content: prompt },
  ];
  if (isApiClient(chosenAi)) {
    const res = await apiTurn(chosenAi, model, turns, []);
    return res.text;
  }
  if (claudeGateway()) {
    const res = await anthropicTurn(model, turns, []);
    return res.text;
  }
  const res = await runHeadless(root, {
    model,
    prompt: turns[0].content + '\n\n' + turns[1].content,
    textOnly: true,
    readOnly: true,
  });
  return res.text;
}

export async function distillSolutionDraft(
  root,
  {
    selector,
    includeGit = false,
    draftDir: customDraftDir,
    slug: customSlug,
    version,
    ai,
    model,
    llmTurn,
  } = {},
) {
  const material = collectDistillMaterial(root, { selector, includeGit });
  let existingDraft = null;
  if (customDraftDir && fs.existsSync(path.join(customDraftDir, 'payload', 'manifest.json'))) {
    existingDraft = readDraft(customDraftDir);
  }

  const prompt = buildDistillPrompt(material, existingDraft);
  const replyText = llmTurn
    ? await llmTurn({ prompt, material, existingDraft })
    : await invokeConfiguredLlm(root, { ai, model, prompt });
  const parsed = extractJsonObject(replyText);

  const retired = new Set(existingDraft?.meta?.retired_constraint_ids ?? []);
  const existingByTitle = new Map(
    (existingDraft?.payload.constraints ?? []).map((c) => [c.title.trim(), c.constraint_id]),
  );
  const existingIds = new Set(
    (existingDraft?.payload.constraints ?? []).map((c) => c.constraint_id),
  );
  const ruleSeedIds = material.rules.map((r) => r.id);

  const rawConstraints = Array.isArray(parsed.constraints) ? parsed.constraints : [];
  const usedIds = new Set();
  const normalizedConstraints = rawConstraints.map((c, idx) => {
    let cid = typeof c.constraint_id === 'string' ? c.constraint_id.trim() : '';
    const title = String(c.title ?? '').trim();
    if (existingIds.has(cid) && !retired.has(cid) && !usedIds.has(cid)) {
      // 沿用已有草稿中的稳定 constraint_id
    } else if (existingByTitle.has(title) && !usedIds.has(existingByTitle.get(title))) {
      cid = existingByTitle.get(title);
    } else if (!existingDraft && ruleSeedIds[idx] && validStableId(ruleSeedIds[idx]) && !usedIds.has(ruleSeedIds[idx])) {
      cid = ruleSeedIds[idx];
    } else if (!validStableId(cid) || retired.has(cid) || usedIds.has(cid)) {
      cid = newConstraintId();
    }
    usedIds.add(cid);
    return {
      constraint_id: cid,
      title: title || cid,
      why: String(c.why ?? '').trim(),
      what: String(c.what ?? '').trim(),
      scope: String(c.scope ?? '.').trim() || '.',
      trigger: String(c.trigger ?? '').trim(),
      requires_scaffold: Boolean(c.requires_scaffold),
      requires_scaffold_reason: String(c.requires_scaffold_reason ?? '').trim(),
      check_ids: Array.isArray(c.check_ids) ? c.check_ids : [],
    };
  });

  const finalSlug = slugify(
    customSlug || existingDraft?.payload.slug || parsed.slug || parsed.presentation?.title || 'solution',
  );
  const targetDir = customDraftDir
    ? path.resolve(root, customDraftDir)
    : path.join(draftsRoot(root), finalSlug);

  const solutionId = existingDraft?.payload.solution_id || newSolutionId();
  const draft = writeDraft(targetDir, {
    solution_id: solutionId,
    slug: finalSlug,
    version: version || existingDraft?.payload.version || '1.0.0',
    presentation: {
      title: String(parsed.presentation?.title || material.rules[0]?.title || finalSlug),
      background_md: String(parsed.presentation?.background_md ?? parsed.summary ?? ''),
      scenarios_md: String(parsed.presentation?.scenarios_md ?? ''),
    },
    summary: String(parsed.summary ?? parsed.presentation?.background_md ?? ''),
    environment: {
      stacks: Array.isArray(parsed.environment?.stacks) && parsed.environment.stacks.length
        ? parsed.environment.stacks
        : material.stacks,
      projects: [],
      runtime: String(parsed.environment?.runtime ?? ''),
      notes: String(parsed.environment?.notes ?? ''),
    },
    parameters: Array.isArray(parsed.parameters) ? parsed.parameters : [],
    constraints: normalizedConstraints,
    scaffolds: Array.isArray(parsed.scaffolds) ? parsed.scaffolds : [],
    steps: Array.isArray(parsed.steps) ? parsed.steps : [],
    checks: Array.isArray(parsed.checks) ? parsed.checks : [],
    source_rule_ids: material.rules.map((r) => r.id),
  });

  const secretWarnings = scanDraftSecrets(targetDir);
  return {
    draftDir: targetDir,
    draft,
    secretWarnings,
  };
}
