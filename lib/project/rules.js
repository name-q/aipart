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
import { reviewFor } from './review-state.js';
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
  const sourceIds = Array.isArray(raw.sourceIds)
    ? raw.sourceIds.filter((value) => typeof value === 'string' && /^[\w-]{1,64}$/.test(value)) : [];
  // created 只用来排列显示顺序；旧规则没有时按存储顺序排在前面。
  const created = Number.isFinite(raw.created) ? raw.created : undefined;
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
    ...(sourceIds.length ? { sourceIds } : {}),
    ...(created ? { created } : {}),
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

// 序号只用来显示和跳转：按创建顺序从 1 连续编号，删除后后面的往前补。
// 交给 AI 和保存记录时一律用 id，序号不落盘。
export function numberRules(items) {
  return items
    .map((rule, index) => ({ rule, index }))
    .sort((a, b) => (a.rule.created ?? 0) - (b.rule.created ?? 0) || a.index - b.index)
    .map(({ rule }, i) => ({ ...rule, no: i + 1 }));
}

export function rules(root) {
  return numberRules(rawRules(root).map((raw) => normalizeRule(raw, { root })));
}

// 只删 aipart 里的记录，调用前确认检查已撤掉，或它只是旧版导入的重复占位记录。
export function deleteRule(root, rule) {
  const entry = change(root, ruleName(rule.id), null);
  if (entry.before === null) throw Error(t('project.rule.changed'));
  return [entry];
}

export function saveRule(root, rule, previous) {
  // 序号是显示用的，不保存；新规则记下创建时间，决定它排在最后。
  const { no: _no, ...data } = rule;
  const created = previous?.created ?? rule.created ?? (previous ? undefined : Date.now());
  const entry = change(root, ruleName(rule.id), json({ ...data, ...(created ? { created } : {}) }));
  const stored = entry.before === null ? null : normalizeRule(JSON.parse(entry.before), { root });
  // 比较是否被别处改过时，不看显示用的序号和排序用的创建时间。
  const content = ({ no: _n, created: _c, ...rest }) => JSON.stringify(rest);
  const unchanged = stored && previous && content(stored) === content(previous);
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
  items.splice(0, items.length, ...numberRules(items));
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
  // 档案的状态：
  // fresh 基础文件没变，或者变了但 AI 复核过、确认不影响检查方案；
  // review 基础文件变了，还没复核（不提示用户，空闲时交给 AI 看）；
  // drift 复核过，改动影响了检查方案，需要抹平；
  // outdated 旧版档案，需要重新列基础文件；missing 还没有档案。
  let archive = null;
  let state = { state: 'missing', changed: [] };
  let review = null;
  try {
    archive = readArchive(root);
    if (!archive) issues.push(t('project.issues.noArchive'));
    else {
      state = archiveState(root, archive);
      if (state.state === 'changed') {
        review = reviewFor(root, state.changed);
        state = { ...state, state: !review ? 'review' : review.verdict === 'drift' ? 'drift' : 'fresh' };
      }
      if (state.state === 'drift')
        issues.push(t('project.issues.drift', { files: state.changed, reason: review.reason }));
      if (state.state === 'outdated') issues.push(t('project.issues.outdatedArchive'));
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
      reason: review?.reason ?? '',
      files: archive?.files ?? [],
      summary: archive?.summary ?? '',
      checks: archive?.checks ?? [],
    },
    issues,
  };
}
