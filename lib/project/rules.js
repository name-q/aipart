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
  // 序号给人看、给 AI 引用，创建后不变；旧规则没有序号时在 rules() 里按创建顺序补上。
  const no = Number.isInteger(raw.no) && raw.no > 0 ? raw.no : undefined;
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
    ...(no ? { no } : {}),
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

// 按序号排好的规则。没有序号的旧规则按存储顺序依次补上最小的空闲序号，
// 这样其中一条先写入序号后，其余旧规则的序号也不会变。
export function numberRules(items) {
  const used = new Set(items.map((rule) => rule.no).filter(Boolean));
  let next = 1;
  const free = () => {
    while (used.has(next)) next++;
    used.add(next);
    return next;
  };
  return items
    .map((rule) => (rule.no ? rule : { ...rule, no: free() }))
    .sort((a, b) => a.no - b.no);
}

export const nextRuleNo = (items) => Math.max(0, ...items.map((rule) => rule.no ?? 0)) + 1;

export function rules(root) {
  return numberRules(rawRules(root).map((raw) => normalizeRule(raw, { root })));
}

// 删除一条规则：只删 aipart 里的记录，调用前确认它已停用、项目里的检查已撤掉。
// 同时把其余旧规则补上的序号写入，删掉一条后其他规则的序号不变。
export function deleteRule(root, rule) {
  const entry = change(root, ruleName(rule.id), null);
  if (entry.before === null) throw Error(t('project.rule.changed'));
  const stored = new Map(rawRules(root).map((raw) => [raw.id, raw]));
  const keep = rules(root)
    .filter((item) => item.id !== rule.id && !Number.isInteger(stored.get(item.id)?.no))
    .map((item) => change(root, ruleName(item.id), json({ ...stored.get(item.id), no: item.no })));
  return [entry, ...keep];
}

export function saveRule(root, rule, previous) {
  // 序号一旦有了就不变：沿用原规则的序号，新规则排在最后。
  const no = previous?.no ?? rule.no ?? nextRuleNo(rules(root));
  const entry = change(root, ruleName(rule.id), json({ ...rule, no }));
  const stored = entry.before === null ? null : normalizeRule(JSON.parse(entry.before), { root });
  // 比较时不看序号：读出来的规则可能刚补上序号，还没写回。
  const withoutNo = ({ no: _no, ...rest }) => JSON.stringify(rest);
  const unchanged = stored && previous && withoutNo(stored) === withoutNo(previous);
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
