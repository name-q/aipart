import { createHash } from 'node:crypto';
import { t } from '../i18n/index.js';
import { PUSH_PATH, ruleTextBundle } from '../platform/bundle.js';
import { currentLogin, identify, invalid, sameOwner } from '../platform/terminal.js';
import { redactText } from '../task/trace.js';
import { clear, confirm, menu, panel, progress } from '../ui/index.js';
import { clean } from './format.js';
import { describeError } from './platform.js';
import { choice, stopped } from './prompts.js';

function publication(rule, kind, owner) {
  // Platform 的包 ID 在整个实例内唯一，规则和经验不能共用本地规则 ID。
  const key = JSON.stringify([owner.user, owner.org, rule.id]);
  const slug = `${kind}-${createHash('sha256').update(key).digest('hex').slice(0, 32)}`;
  const text = (value) => redactText(value).split('\n').map(clean).join('\n');
  const title = text(rule.title);
  const content = text(rule.content);
  const sections = [['exceptions', rule.exceptions], ['decisions', rule.decisions]];
  if (kind === 'exp') sections.push(['implementation', rule.landed?.summary], ['verify', rule.landed?.verify]);
  const guide = [`# ${title}`, content, ...sections.filter(([, value]) => value)
    .map(([label, value]) => t(`cli.rule.${label}`, { text: text(value) }))].join('\n\n');
  return ruleTextBundle({ kind, slug, title, content, guide });
}

const matches = (item, bundle) => item?.id === bundle.slug && item.kind === bundle.kind &&
  item.mine === true && item.status === 'published';

async function publish(login, owner, bundle) {
  return identify(login, async (connection) => {
    if (!sameOwner(connection.owner, owner)) throw Error(t('cli.upload.changed'));
    if (connection.readOnly) throw Error(t('cli.upload.forbidden'));
    const { request } = connection;
    try {
      const { data } = await request(`/api/v1/store/${bundle.slug}`);
      if (!matches(data, bundle)) throw Error(t('cli.upload.conflict'));
    } catch (error) {
      if (error.status !== 404 || error.code !== 'NOT_FOUND') throw error;
    }
    const { data } = await request(PUSH_PATH, 'POST', bundle);
    if (!matches(data, bundle)) throw invalid();
    return data.id;
  });
}

// 取消时返回详情；成功或失败则保留结果，回到控制台。
export async function uploadRule(rule) {
  const kind = await menu(t('cli.upload.title'), [
    choice('rule', t('cli.upload.rule'), t('cli.upload.ruleHint')),
    choice('exp', t('cli.upload.exp'), t('cli.upload.expHint')),
    choice('', t('cli.common.back')),
  ]);
  if (!kind) return false;
  try {
    const login = currentLogin();
    const { owner, displayName, readOnly } = await progress(t('cli.upload.loading'), () =>
      identify(login, ({ owner, displayName, readOnly }) => ({ owner, displayName, readOnly })));
    if (readOnly) throw Error(t('cli.upload.forbidden'));
    const bundle = publication(rule, kind, owner);
    const label = t(`cli.upload.${kind}`);
    const target = `${owner.instance} · ${clean(displayName)}`;
    clear();
    panel(t('cli.upload.preview', { kind: label }), [bundle.guide_md, t('cli.upload.scope')], 'warn');
    if (!(await confirm(`${target}\n${t('cli.upload.confirm', { kind: label })}`, { paged: true }))) return false;
    const id = await progress(t('cli.upload.sending'), () => publish(login, owner, bundle));
    panel(t('cli.upload.done', { kind: label, title: bundle.name }), [target, id], 'ok');
  } catch (error) {
    if (stopped(error)) throw error;
    const message = error.status === 401 || ['notLoggedIn', 'memoryLost'].includes(error.code)
      ? t('repair.login') : error.status === 403 ? t('cli.upload.forbidden') : clean(describeError(error));
    panel(t('cli.upload.failed'), [message], 'err');
  }
  return true;
}
