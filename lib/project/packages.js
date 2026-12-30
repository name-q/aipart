import { createHash } from 'node:crypto';
import { change, json, read, target } from './files.js';
import { databaseName, listData } from './storage.js';

const key = (instance, id) => '@data/packages/' + createHash('sha256')
  .update(JSON.stringify([instance ?? '', id])).digest('hex');

export function packages(root) {
  return listData(target(root, databaseName), 'packages/').map(({ value }) => JSON.parse(value));
}

export function packageEdit(root, pack, { instance = '', localRuleId, status, error, version } = {}) {
  instance ??= '';
  const id = pack.id ?? pack.slug;
  if (typeof id !== 'string' || !/^[\w-]{1,64}$/.test(id) || !['rule', 'exp', 'scaffold'].includes(pack.kind))
    throw Error('Invalid package identity');
  if (!['pending', 'landed', 'failed'].includes(status)) throw Error('Invalid package status');
  const name = key(instance, id);
  const previous = JSON.parse(read(root, name) ?? 'null');
  const requestedVersion = version ?? pack.version ?? previous?.requestedVersion ?? null;
  return change(root, name, json({
    id, kind: pack.kind, name: pack.name ?? previous?.name ?? id, instance,
    sourceRuleId: pack.trace?.rule_id ?? previous?.sourceRuleId ?? null,
    localRuleId: localRuleId ?? previous?.localRuleId ?? null,
    requestedVersion, version: status === 'landed' ? requestedVersion : previous?.version ?? null,
    status, ...(error ? { error: String(error).slice(0, 2000) } : {}),
  }));
}

export function packageFor(root, instance, id) {
  return JSON.parse(read(root, key(instance, id)) ?? 'null');
}
