import { t } from '../i18n/index.js';
import { ruleTextBundle } from '../platform/bundle.js';
import { fingerprint, installed, linksFor, publicationId, pushVersion, remember } from '../platform/rule-versions.js';
import { readTraceSafe } from '../platform/trace-reader.js';
import { currentLogin, identify, sameOwner } from '../platform/terminal.js';
import { redactText } from '../task/trace.js';
import { clear, confirm, menu, panel, progress } from '../ui/index.js';
import { clean } from './format.js';
import { describeError } from './platform.js';
import { choice, stopped } from './prompts.js';

const text = (value) => redactText(value).split('\n').map(clean).join('\n');

export function publication(root, rule, kind, owner) {
  const slug = publicationId(owner, rule.id, kind);
  const links = linksFor(root, owner.instance, rule.id);
  const link = links.find((entry) => entry.id === slug);
  const parent = links.find((entry) => entry.version && entry.id !== publicationId(owner, rule.id, entry.kind));
  const ruleId = link?.ruleId ?? (parent ? publicationId(owner, rule.id, 'rule') : rule.id);
  const bundle = ruleTextBundle(rule, { kind, slug, ruleId });
  if (parent) bundle.trace.derived_from = { id: parent.id, version: parent.version };
  return { bundle, link };
}

// 仅使用本规则的独立录制，不采集工作区文件或其他任务的 latest.json。
function recordedExamples(root, rule) {
  if (!rule.id) throw Error(t('cli.upload.noRecording'));
  const recording = readTraceSafe(root, rule.id);
  if (recording?.schema !== 'aipart-trace/v1' || !Array.isArray(recording.ruleIds) ||
      recording.ruleIds.length !== 1 || recording.ruleIds[0] !== rule.id ||
      !Array.isArray(recording.conversation) || !Array.isArray(recording.diffs))
    throw Error(t('cli.upload.noRecording'));
  const conversation = recording.conversation.map((event) => {
    const row = {};
    for (const key of ['role', 'kind', 'text', 'question', 'answer', 'proposalTitle', 'mode', 'path', 'query', 'command']) {
      if (typeof event?.[key] === 'string') row[key] = text(event[key]);
    }
    return row;
  }).filter((row) => Object.keys(row).length);
  const changes = [];
  const files = [];
  for (const change of recording.diffs) {
    if (typeof change?.path !== 'string' || typeof change.diff !== 'string') continue;
    const target = text(change.path);
    const diff = text(change.diff);
    if (!target.trim() || !diff.trim() || /^(?:[a-z]:|[\\/])|(?:^|[\\/])\.\.(?:[\\/]|$)/i.test(target)) continue;
    changes.push({ target, diff });
    const added = diff.split('\n').filter((line) => line.startsWith('+') && !line.startsWith('+++ '));
    const content = added.map((line) => line.slice(1)).join('\n');
    if (content.trim()) files.push({ path: target, kind: 'snippet', content });
  }
  if (!changes.length) throw Error(t('cli.upload.noRecording'));
  return { conversation, changes, files };
}

async function publish(root, rule, login, owner, bundle, link) {
  return identify(login, async (connection) => {
    if (!sameOwner(connection.owner, owner)) throw Error(t('cli.upload.changed'));
    if (connection.readOnly) throw Error(t('cli.upload.forbidden'));
    const data = await pushVersion(connection.request, bundle, link);
    remember(root, owner.instance, rule, installed(rule, { ...data, trace: bundle.trace }));
    return `${data.id} · v${data.version}`;
  });
}

export async function autoPublish(root, rule, account) {
  const { login, owner } = account;
  const { bundle, link } = publication(root, rule, 'rule', owner);
  bundle.preserve_examples = true;
  remember(root, owner.instance, rule, { ...link, id: bundle.slug, ruleId: bundle.trace.rule_id, kind: 'rule', pending: fingerprint(rule, 'rule') });
  try {
    const id = await progress(t('cli.upload.sending'), () => publish(root, rule, login, owner, bundle, link));
    panel(t('cli.upload.done', { kind: t('cli.upload.rule'), title: bundle.name }), [id], 'ok');
  } catch (error) {
    if (stopped(error)) throw error;
    panel(t('cli.versions.pending'), [clean(describeError(error))], 'warn');
  }
}

// 取消时返回详情；成功或失败则保留结果，回到控制台。
export async function uploadRule(root, rule) {
  const selection = await menu(t('cli.upload.title'), [
    choice('rule', t('cli.upload.rule'), t('cli.upload.ruleHint')),
    choice('recorded', t('cli.upload.recorded'), t('cli.upload.recordedHint')),
    choice('exp', t('cli.upload.exp'), t('cli.upload.expHint')),
    choice('recordedExp', t('cli.upload.recordedExp'), t('cli.upload.recordedHint')),
    choice('', t('cli.common.back')),
  ]);
  if (!selection) return false;
  const recorded = selection === 'recorded' || selection === 'recordedExp';
  const kind = selection === 'recordedExp' || selection === 'exp' ? 'exp' : 'rule';
  try {
    const login = currentLogin();
    const { owner, displayName, readOnly } = await progress(t('cli.upload.loading'), () =>
      identify(login, ({ owner, displayName, readOnly }) => ({ owner, displayName, readOnly })));
    if (readOnly) throw Error(t('cli.upload.forbidden'));
    const { bundle, link } = publication(root, rule, kind, owner);
    const label = t(`cli.upload.${selection}`);
    const lines = [bundle.guide_md];
    if (recorded) {
      const { conversation, changes, files } = recordedExamples(root, rule);
      bundle.trace.conversation = conversation;
      Object.assign(bundle, { changes, files });
      const { trace } = bundle;
      lines.unshift(t('cli.upload.recordedScope'), t('cli.upload.recordedCounts', {
        events: trace.conversation.length, changes: changes.length, snippets: files.length,
      }));
      lines.push(`ID: ${trace.rule_id}`);
      for (const { role, kind, ...fields } of trace.conversation) {
        lines.push([role, kind].filter(Boolean).join(' · '));
        for (const [key, value] of Object.entries(fields)) if (value) lines.push(`${key}: ${value}`);
      }
      for (const change of changes) lines.push(t('cli.upload.diff', { path: change.target }), change.diff);
      for (const file of files) lines.push(t('cli.upload.snippet', { path: file.path }), file.content);
    } else lines.push(t('cli.upload.scope'));
    const target = `${owner.instance} · ${clean(displayName)}`;
    clear();
    panel(t('cli.upload.preview', { kind: label }), lines, 'warn');
    if (!(await confirm(`${target}\n${t('cli.upload.confirm', { kind: label })}`, { paged: true }))) return false;
    const id = await progress(t('cli.upload.sending'), () => publish(root, rule, login, owner, bundle, link));
    panel(t('cli.upload.done', { kind: label, title: bundle.name }), [target, id], 'ok');
  } catch (error) {
    if (stopped(error)) throw error;
    const message = error.status === 401 || ['notLoggedIn', 'memoryLost'].includes(error.code)
      ? t('repair.login') : error.status === 403 ? t('cli.upload.forbidden') : clean(describeError(error));
    panel(t('cli.upload.failed'), [message], 'err');
  }
  return true;
}
