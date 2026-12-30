import { t } from '../i18n/index.js';
import { currentLogin, identify, sameOwner } from '../platform/terminal.js';
import { fingerprint, linksFor, publicationId, versions, versionState } from '../platform/rule-versions.js';
import { confirm, panel, progress } from '../ui/index.js';
import { clean } from './format.js';
import { describeError } from './platform.js';
import { stopped } from './prompts.js';

function unavailable(error) {
  if (stopped(error)) throw error;
  panel(t('cli.versions.unavailable'), [clean(describeError(error))], 'warn');
}

export async function publishingAccount() {
  try {
    const login = currentLogin();
    if (!login) return;
    return await identify(login, ({ owner, displayName, readOnly }) => readOnly ? undefined : {
      login, owner, label: `${owner.instance} · ${clean(displayName)}`,
    }, AbortSignal.timeout(3000));
  } catch (error) {
    unavailable(error);
  }
}

export async function checkVersions(root, rules, offline) {
  const entries = new Map();
  try {
    const login = currentLogin();
    if (!login) return entries;
    const ids = [];
    for (const rule of rules) {
      const links = linksFor(root, login.instance, rule.id);
      entries.set(rule.id, links.map((link) => versionState(rule, link)));
      ids.push(...links.map((link) => link.id));
    }
    if (!ids.length || offline) return entries;
    await identify(login, async ({ request, owner, readOnly }) => {
      const latest = await versions(request, ids);
      for (const rule of rules) {
        entries.set(rule.id, entries.get(rule.id).map(({ link }) => {
          const state = versionState(rule, link, latest.get(link.id));
          const retry = link.pending === fingerprint(rule, 'rule') && !state.newer && !readOnly && link.id === publicationId(owner, rule.id, 'rule');
          return { ...state, owner, login, retry };
        }));
      }
    }, AbortSignal.timeout(3000));
  } catch (error) {
    unavailable(error);
  }
  return entries;
}

export async function latestRevision(rule, state) {
  const { login, owner, remote, link, dirty } = state;
  const pack = await progress(t('cli.versions.fetching'), () => identify(login, async (connection) => {
    if (!sameOwner(connection.owner, owner)) throw Error(t('cli.upload.changed'));
    const { data } = await connection.request(`/api/v1/store/${link.id}`);
    if (!state.newer || data?.id !== link.id || data.kind !== link.kind || data.version !== remote.version ||
        data.status !== 'published' || data.trace?.rule_id !== link.ruleId || data.mine !== remote.mine ||
        typeof data.guide_md !== 'string' || !data.guide_md.trim() || data.guide_md.length > 32000)
      throw Error(t('cli.versions.stale'));
    return data;
  }));
  panel(state.text, [clean(pack.name), ...pack.guide_md.split('\n').map(clean),
    ...(dirty ? [t('cli.versions.merge')] : [])], dirty ? 'warn' : undefined);
  if (!(await confirm(t('cli.versions.confirm'), { paged: true }))) return;
  return { target: rule, remote: { pack, link, dirty, instance: login.instance } };
}
