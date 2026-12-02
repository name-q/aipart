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
import { t } from '../i18n/index.js';

export const stageNames = ['code', 'commit', 'ci'];
export const statusNames = ['landed', 'pending', 'failed'];

export function validateScope(root, scope, tr = t) {
  if (scope === '.') return scope;
  if (
    typeof scope !== 'string' ||
    path.isAbsolute(scope) ||
    path.normalize(scope) !== scope ||
    scope.startsWith('.') ||
    !fs.statSync(target(root, scope), { throwIfNoEntry: false })?.isDirectory()
  )
    throw Error(tr('project.rule.invalidScope'));
  return scope;
}

const text = (value, name, max = 2000, tr = t) => {
  if (typeof value !== 'string' || !value.trim())
    throw Error(tr('project.rule.required', { name: tr('project.rule.' + name) }));
  return value.trim().slice(0, max);
};
const optionalText = (value, max = 2000) =>
  typeof value === 'string' ? value.trim().slice(0, max) : '';

const levelAliases = new Map([
  ['warn', 'warn'],
  ['warning', 'warn'],
  ['error', 'error'],
  ['block', 'error'],
  ['false', false],
  ['off', false],
  ['none', false],
  ['', false],
]);

function normalizeLevel(stage, level, tr) {
  if (level === false || level === null || level === undefined) return false;
  if (typeof level === 'string' && levelAliases.has(level.trim().toLowerCase()))
    return levelAliases.get(level.trim().toLowerCase());
  throw Error(
    tr('project.rule.invalidLevel', { stage, value: JSON.stringify(level) }),
  );
}

function normalizeStages(stages, tr) {
  if (stages !== undefined && (typeof stages !== 'object' || Array.isArray(stages)))
    throw Error(tr('project.rule.stagesObject'));
  const result = {};
  for (const [stage, level] of Object.entries(stages ?? {})) {
    if (!stageNames.includes(stage))
      throw Error(tr('project.rule.invalidStage', { stage }));
    result[stage] = normalizeLevel(stage, level, tr);
  }
  return result;
}

function normalizeLanded(landed, tr) {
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
      throw Error(tr('project.rule.invalidFile'));
  return {
    summary: optionalText(landed.summary),
    files: files.filter(Boolean),
    verify: optionalText(landed.verify, 1000),
  };
}

// tr 决定错误提示的语言：界面里用当前界面语言，回执校验时用项目语言。
export function normalizeRule(raw, { root, tr = t } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    throw Error(tr('project.rule.notObject'));
  const id = raw.id ?? randomUUID();
  if (!/^[\w-]{1,64}$/.test(id)) throw Error(tr('project.rule.invalidId'));
  const landed = normalizeLanded(raw.landed, tr);
  const status = raw.status ?? (landed ? 'landed' : 'pending');
  if (!statusNames.includes(status)) throw Error(tr('project.rule.invalidStatus'));
  if (status === 'failed' && !optionalText(raw.error))
    throw Error(tr('project.rule.failedReason'));
  const notes = {};
  for (const stage of stageNames)
    if (typeof raw.notes?.[stage] === 'string' && raw.notes[stage].trim())
      notes[stage] = raw.notes[stage].trim().slice(0, 300);
  return {
    id,
    title: text(raw.title, 'title', 200, tr),
    content: text(raw.content, 'content', 2000, tr),
    exceptions: optionalText(raw.exceptions),
    decisions: optionalText(raw.decisions),
    scope: root ? validateScope(root, raw.scope ?? '.', tr) : (raw.scope ?? '.'),
    enabled: raw.enabled !== false,
    stages: normalizeStages(raw.stages, tr),
    ...(Object.keys(notes).length ? { notes } : {}),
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
    throw Error(t('project.rule.changed'));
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
      issues.push(t('project.issues.ruleUnreadable', { message: error.message }));
    }
  }
  for (const rule of items) {
    if (rule.status === 'pending')
      issues.push(t('project.issues.pending', { title: rule.title }));
    if (rule.status === 'failed')
      issues.push(
        t('project.issues.failed', { title: rule.title, error: rule.error }),
      );
    for (const file of rule.landed?.files ?? [])
      if (read(root, file) === null)
        issues.push(t('project.issues.ruleFileMissing', { title: rule.title, file }));
  }
  let archive = null;
  let state = { state: 'missing', changed: [] };
  try {
    archive = readArchive(root);
    if (!archive) issues.push(t('project.issues.noArchive'));
    else {
      state = archiveState(root, archive);
      if (state.state === 'stale')
        issues.push(t('project.issues.staleArchive'));
    }
  } catch (error) {
    issues.push(t('project.issues.archiveUnreadable', { message: error.message }));
  }
  const local = JSON.parse(read(root, '@local/settings.json') ?? '{}');
  const defaultAI = agents.includes(p.defaultAI) ? p.defaultAI : null;
  const ai = agents.includes(local.ai) ? local.ai : defaultAI;
  if (!ai)
    issues.push(t('project.issues.unsupportedAI'));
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
      files: archive?.files ?? [],
      summary: archive?.summary ?? '',
      checks: archive?.checks ?? [],
    },
    issues,
  };
}
