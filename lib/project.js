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
import { agents } from './client.js';
import { defaultDocs, docEdits, validateDocs } from './docs.js';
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
  if (!raw) throw Error('项目尚未接入，请先运行 aipart init');
  const p = JSON.parse(raw);
  if (p.format > formatVersion || p.template > templateVersion)
    throw Error('项目版本需要更新的 aipart');
  return p;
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
    title: raw.title ?? raw.decision?.slice(0, 200) ?? '未命名规则',
    content: raw.decision ?? raw.title ?? '',
    exceptions: raw.exceptions ?? '',
    decisions: raw.suggestion ?? '',
    scope: raw.scope ?? '.',
    enabled: raw.enabled !== false,
    stages,
    landed: files.length
      ? { summary: '旧版登记的配置', files, verify: '' }
      : null,
    status: 'pending',
  };
}

export function init(root, ai, upgrade, docs) {
  if (!agents.includes(ai)) throw Error('请选择 ' + agents.join(' / '));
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
      };
  if ((p.template < templateVersion || p.format < formatVersion) && !upgrade)
    throw Error('需要 init --upgrade');
  const edits = docEdits(root, validateDocs(docs ?? p.docs ?? defaultDocs));
  if (p.format < formatVersion) {
    for (const raw of rawRules(root))
      edits.push(change(root, ruleName(raw.id), json(upgradeRule(raw))));
    p.format = formatVersion;
  }
  p.docs = validateDocs(docs ?? p.docs ?? defaultDocs);
  p.template = templateVersion;
  if (!agents.includes(p.defaultAI)) p.defaultAI = ai;
  if (!agents.includes(p.initialAI)) p.initialAI = ai;
  p.agents = [
    ...new Set([...p.agents.filter((name) => agents.includes(name)), ai]),
  ];
  edits.push(change(root, manifest, json(p)));
  return edits;
}
