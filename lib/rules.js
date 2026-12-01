import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { change, json, read, target } from './files.js';
import {
  agents,
  project,
  rawRules,
  ruleName,
  templateVersion,
} from './project.js';
import { docIssues } from './docs.js';
import { archiveState, readArchive } from './archive.js';

export const stageNames = ['code', 'commit', 'ci'];
export const statusNames = ['landed', 'pending', 'failed'];

export function validateScope(root, scope) {
  if (scope === '.') return scope;
  if (
    typeof scope !== 'string' ||
    path.isAbsolute(scope) ||
    path.normalize(scope) !== scope ||
    scope.startsWith('.') ||
    !fs.statSync(target(root, scope), { throwIfNoEntry: false })?.isDirectory()
  )
    throw Error('无效的应用范围');
  return scope;
}

const text = (value, name, max = 2000) => {
  if (typeof value !== 'string' || !value.trim())
    throw Error('请填写' + name);
  return value.trim().slice(0, max);
};
const optionalText = (value, max = 2000) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

function normalizeStages(stages) {
  const result = {};
  for (const [stage, level] of Object.entries(stages ?? {})) {
    if (!stageNames.includes(stage))
      throw Error('无效的生效位置：' + stage);
    if (level === false) result[stage] = false;
    else if (level === 'warn' || level === 'error') result[stage] = level;
    else throw Error('无效的拦截级别：' + stage);
  }
  return result;
}

function normalizeLanded(landed) {
  if (!landed || typeof landed !== 'object') return null;
  const files = Array.isArray(landed.files) ? landed.files : [];
  for (const file of files)
    if (
      typeof file !== 'string' ||
      !file ||
      path.isAbsolute(file) ||
      path.normalize(file).startsWith('..') ||
      file.split(/[\\/]/).some((part) => ['.git', '.aipart'].includes(part))
    )
      throw Error('登记的文件路径无效');
  return {
    summary: optionalText(landed.summary),
    files: files.filter(Boolean),
    verify: optionalText(landed.verify, 1000),
  };
}

export function normalizeRule(raw, { root } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw Error('规则必须是对象');
  const id = raw.id ?? randomUUID();
  if (!/^[\w-]{1,64}$/.test(id)) throw Error('规则编号无效');
  const landed = normalizeLanded(raw.landed);
  const status = raw.status ?? (landed ? 'landed' : 'pending');
  if (!statusNames.includes(status)) throw Error('规则状态无效');
  if (status === 'failed' && !optionalText(raw.error))
    throw Error('落地失败的规则需要说明原因');
  return {
    id,
    title: text(raw.title, '标题', 200),
    content: text(raw.content, '约定内容'),
    exceptions: optionalText(raw.exceptions),
    decisions: optionalText(raw.decisions),
    scope: root ? validateScope(root, raw.scope ?? '.') : (raw.scope ?? '.'),
    enabled: raw.enabled !== false,
    stages: normalizeStages(raw.stages),
    landed,
    status,
    ...(status === 'failed' ? { error: optionalText(raw.error) } : {}),
  };
}

export function rules(root) {
  return rawRules(root).map((raw) => normalizeRule(raw, { root }));
}

export function saveRule(root, rule, previous) {
  const entry = change(root, ruleName(rule.id), json(rule));
  const unchanged =
    entry.before !== null &&
    previous &&
    JSON.stringify(normalizeRule(JSON.parse(entry.before), { root })) ===
      JSON.stringify(previous);
  if (previous ? !unchanged : entry.before !== null)
    throw Error('规则已发生修改，请重新查看');
  return entry;
}

export function snapshot(root) {
  const p = project(root);
  const issues = docIssues(root, p.docs ?? []);
  const items = [];
  for (const raw of rawRules(root)) {
    try {
      items.push(normalizeRule(raw, { root }));
    } catch (error) {
      issues.push('规则无法读取：' + error.message);
    }
  }
  for (const rule of items) {
    if (rule.status === 'pending') issues.push('待落地：' + rule.title);
    if (rule.status === 'failed')
      issues.push(
        '落地失败：' +
          rule.title +
          (rule.error ? ' — ' + rule.error : ''),
      );
    for (const file of rule.landed?.files ?? [])
      if (read(root, file) === null)
        issues.push(rule.title + '：登记的文件不存在 ' + file);
  }
  let archive = null;
  let state = { state: 'missing', changed: [] };
  try {
    archive = readArchive(root);
    if (!archive) issues.push('还没有项目档案，请运行 aipart init');
    else {
      state = archiveState(root, archive);
      if (state.state === 'stale')
        issues.push('项目档案已过期，建议对齐');
    }
  } catch (error) {
    issues.push('项目档案无法读取：' + error.message);
  }
  const local = JSON.parse(read(root, '@local/settings.json') ?? '{}');
  const defaultAI = agents.includes(p.defaultAI) ? p.defaultAI : null;
  const ai = agents.includes(local.ai) ? local.ai : defaultAI;
  if (!ai)
    issues.push(
      '先前配置的工具已不受支持，请运行 aipart init 重新选择。',
    );
  return {
    format: p.format,
    template: p.template,
    availableTemplate: templateVersion,
    docs: p.docs ?? [],
    defaultAI,
    ai,
    agents: p.agents.filter((name) => agents.includes(name)),
    rules: items,
    archive: {
      state: state.state,
      changed: state.changed,
      commit: archive?.commit ?? '',
      files: archive?.files ?? [],
      summary: archive?.summary ?? '',
      checks: archive?.checks ?? [],
    },
    issues,
  };
}
