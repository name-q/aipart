import fs from 'node:fs';
import path from 'node:path';
import { change, json, read, target } from './files.js';
import {
  databaseName,
  hasDatabase,
  listData,
  manifest,
  ruleName,
} from './storage.js';
import { agents } from '../ai/client.js';
import { defaultDocs, docEdits, validateDocs } from './docs.js';
import { defaultLocale, isLocale, locale, t } from '../i18n/index.js';
export { agents };
export { manifest, ruleName };
export const templateVersion = 5;
export const formatVersion = 2;

export function findRoot(cwd) {
  for (let dir = cwd; ; dir = path.dirname(dir)) {
    if (hasDatabase(dir) || fs.existsSync(path.join(dir, '.git'))) return dir;
    if (path.dirname(dir) === dir) return cwd;
  }
}
export function project(root) {
  const raw = read(root, manifest);
  if (!raw) throw Error(t('project.errors.notInitialized'));
  const p = JSON.parse(raw);
  if (p.format > formatVersion || p.template > templateVersion)
    throw Error(t('project.errors.needsNewer'));
  return p;
}
// 项目文档和 AI 任务说明用的语言，第一次 init 时取当时的界面语言，之后固定。
export function projectLanguage(root) {
  const raw = read(root, manifest);
  const lang = raw ? JSON.parse(raw).language : undefined;
  return isLocale(lang) ? lang : defaultLocale;
}
export function rawRules(root) {
  return listData(target(root, databaseName), 'rules/').map(({ value }) =>
    JSON.parse(value),
  );
}

const level = (value) =>
  value === 'error' ? 'error' : value === 'warn' ? 'warn' : false;

function upgradeRule(raw) {
  const stages = {};
  for (const stage of ['code', 'commit', 'ci'])
    if (raw.stages?.[stage]) stages[stage] = level(raw.stages[stage]);
  const files = Object.values(raw.bindings ?? {})
    .map((binding) => binding?.file)
    .filter(Boolean);
  return {
    id: raw.id,
    title: raw.title ?? raw.decision?.slice(0, 200) ?? t('project.upgrade.untitled'),
    content: raw.decision ?? raw.title ?? '',
    exceptions: raw.exceptions ?? '',
    decisions: raw.suggestion ?? '',
    scope: raw.scope ?? '.',
    enabled: raw.enabled !== false,
    stages,
    landed: files.length
      ? { summary: t('project.upgrade.legacyConfig'), files, verify: '' }
      : null,
    status: 'pending',
  };
}

export function init(root, ai, upgrade, docs) {
  if (!agents.includes(ai)) throw Error(t('project.errors.chooseAI', { names: agents.join(' / ') }));
  const exists = read(root, manifest) !== null;
  const p = exists
    ? project(root)
    : {
        format: formatVersion,
        template: templateVersion,
        initialAI: ai,
        defaultAI: ai,
        agents: [],
        docs: defaultDocs,
        language: locale(),
      };
  if ((p.template < templateVersion || p.format < formatVersion) && !upgrade)
    throw Error(t('project.errors.outdated'));
  p.docs = validateDocs(docs ?? p.docs ?? defaultDocs);
  if (!isLocale(p.language)) p.language = defaultLocale;
  const edits = docEdits(root, p.docs, p.language);
  if (p.format < formatVersion) {
    for (const raw of rawRules(root))
      edits.push(change(root, ruleName(raw.id), json(upgradeRule(raw))));
    p.format = formatVersion;
  }
  p.template = templateVersion;
  if (!agents.includes(p.defaultAI)) p.defaultAI = ai;
  if (!agents.includes(p.initialAI)) p.initialAI = ai;
  p.agents = [
    ...new Set([...p.agents.filter((name) => agents.includes(name)), ai]),
  ];
  edits.push(change(root, manifest, json(p)));
  return edits;
}
