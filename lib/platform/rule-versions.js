import { createHash } from 'node:crypto';
import { apply, change, json, read } from '../project/files.js';
import { t } from '../i18n/index.js';
import { invalid } from './client.js';
import { packageEdit } from '../project/packages.js';

const hash = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const publicationId = (owner, id, kind) => `${kind}-${hash([owner.user, owner.org, id]).slice(0, 32)}`;
export const validVersion = (v) =>
  typeof v === 'string' && /^(?:0|[1-9]\d{0,9})\.(?:0|[1-9]\d{0,9})\.(?:0|[1-9]\d{0,9})$/.test(v);

export function compareVersions(a, b) {
  if (!validVersion(a) || !validVersion(b)) return 0;
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    if (pa[i] !== pb[i]) return pa[i] > pb[i] ? 1 : -1;
  }
  return 0;
}
export const fingerprint = (rule, kind) => hash([rule.title, rule.content, rule.exceptions, rule.decisions,
  ...(kind === 'exp' ? [rule.landed?.summary, rule.landed?.verify] : [])]);

// 来源和已安装版本随项目保存，换终端或团队成员后仍能定位同一条平台规则。
const location = (instance, id) => `@data/versions/${hash([instance, id])}`;
export function linksFor(root, instance, id) {
  return JSON.parse(read(root, location(instance, id)) ?? '[]');
}

export function linkEdit(root, instance, id, link) {
  const file = location(instance, id);
  const edit = change(root, file, null);
  const links = JSON.parse(edit.before ?? '[]').filter((entry) => entry.id !== link.id);
  edit.after = json([...links, link]);
  return edit;
}

export function remember(root, instance, rule, link) {
  apply(root, [linkEdit(root, instance, rule.id, link), packageEdit(root, {
    id: link.id, kind: link.kind, name: rule.title, version: link.version, trace: { rule_id: link.ruleId },
  }, { instance, localRuleId: rule.id, status: link.pending ? 'pending' : rule.status, error: rule.error })]);
}

export function installed(rule, pack, merged = false) {
  return {
    id: pack.id, kind: pack.kind, version: pack.version, ruleId: pack.trace?.rule_id ?? pack.id,
    base: fingerprint(rule, pack.kind), merged,
  };
}

export async function versions(request, ids) {
  const items = new Map();
  const unique = [...new Set(ids)];
  for (let start = 0; start < unique.length; start += 50) {
    const batch = unique.slice(start, start + 50);
    if (!batch.every((id) => /^[\w-]{1,64}$/.test(id))) throw invalid();
    const { data } = await request(`/api/v1/pack-versions?ids=${batch.join(',')}`);
    if (data?.versioning !== 1 || !Array.isArray(data.items)) throw Error(t('cli.versions.unsupported'));
    for (const item of data.items) {
      if (!batch.includes(item?.id) || items.has(item.id) || typeof item.mine !== 'boolean' ||
          !validVersion(item.version) || !['rule', 'exp'].includes(item.kind)) throw invalid();
      items.set(item.id, item);
    }
  }
  return items;
}

export function versionState(rule, link, remote) {
  const dirty = link.merged || (link.base && link.base !== fingerprint(rule, link.kind));
  const newer =
    remote &&
    remote.kind === link.kind &&
    validVersion(remote.version) &&
    (!validVersion(link.version) || compareVersions(remote.version, link.version) > 0);
  const label = t(`cli.upload.${link.kind}`);
  const status = newer ? dirty || link.pending ? 'conflict' : 'available' : link.pending ? 'pending' : dirty ? 'dirty' : null;
  const text = [label, link.version && `v${link.version}`, newer && `→ v${remote.version}`,
    status && t(`cli.versions.${status}`)].filter(Boolean).join(' ');
  return { link, remote, text, newer, dirty: Boolean(dirty || link.pending) };
}

export async function pushVersion(request, bundle, link) {
  const latest = (await versions(request, [bundle.slug])).get(bundle.slug);
  if (latest && (!latest.mine || latest.kind !== bundle.kind)) throw Error(t('cli.upload.conflict'));
  if ((latest?.version ?? '') !== (link?.version ?? '')) throw Error(t('cli.versions.stale'));
  const { data } = await request('/api/v1/packs/push', 'POST', {
    ...bundle, expected_version: link?.version ?? '',
  });
  if (data?.id !== bundle.slug || data.kind !== bundle.kind || data.mine !== true ||
      data.status !== 'published' || !validVersion(data.version) ||
      (latest ? compareVersions(data.version, latest.version) < 0 : data.version !== '1.0.0')) throw invalid();
  return data;
}
