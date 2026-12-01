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
  if (p.format !== 1 || p.template > templateVersion)
    throw Error('项目版本需要更新的 aipart');
  return p;
}
export function rules(root) {
  return listData(target(root, databaseName), 'rules/').map(({ value }) =>
    JSON.parse(value),
  );
}
export function init(root, ai, upgrade, docs) {
  if (!agents.includes(ai)) throw Error('请选择 ' + agents.join(' / '));
  const exists = read(root, manifest) !== null;
  const p = exists
    ? project(root)
    : {
        format: 1,
        template: templateVersion,
        initialAI: ai,
        defaultAI: ai,
        agents: [],
      };
  if (p.template < templateVersion && !upgrade)
    throw Error('需要 init --upgrade');
  p.docs = validateDocs(docs ?? p.docs ?? defaultDocs);
  const edits = docEdits(root, p.docs);
  p.template = templateVersion;
  if (!agents.includes(p.defaultAI)) p.defaultAI = ai;
  if (!agents.includes(p.initialAI)) p.initialAI = ai;
  p.agents = [
    ...new Set([...p.agents.filter((name) => agents.includes(name)), ai]),
  ];
  edits.push(change(root, manifest, json(p)));
  return edits;
}
