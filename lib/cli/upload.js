// 控制台规则详情的解决方案草稿提炼与发布入口：
// - 已移除任何携带原始 conversation / Git Diff 的“含录制案例”直传选项（A02）。
// - 统一生成本地明文解决方案草稿，经预览确认后通过统一方案协议发布（默认私有，可选公开）。
import path from 'node:path';
import { t } from '../i18n/index.js';
import { ruleTextBundle } from '../platform/bundle.js';
import { fingerprint, installed, linksFor, publicationId, remember } from '../platform/rule-versions.js';
import { currentLogin, identify, sameOwner } from '../platform/terminal.js';
import { draftsRoot, slugify, suggestNextVersion, writeDraft } from '../solution/draft.js';
import { buildPublishRequest, publishSolutionDraft } from '../solution/publish.js';
import { redactText } from '../task/trace.js';
import { clear, confirm, menu, panel, progress } from '../ui/index.js';
import { clean } from './format.js';
import { describeError } from './platform.js';
import { choice, stopped } from './prompts.js';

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

const cleanBlock = (value) =>
  redactText(value)
    .split('\n')
    .map(clean)
    .join('\n')
    .trim();

export function createRuleSolutionDraft(root, rule, owner) {
  const ownId = owner ? publicationId(owner, rule.id, 'rule') : `sol-${slugify(rule.id, 'rule')}`;
  const links = owner ? linksFor(root, owner.instance, rule.id) : [];
  const priorLink = links.find((entry) => entry.id === ownId);
  const parent = owner
    ? links.find((entry) => entry.version && entry.id !== publicationId(owner, rule.id, entry.kind))
    : undefined;
  const constraintId = priorLink?.ruleId ?? (parent ? ownId : rule.id);
  const slug = slugify(ownId, 'solution');
  const draftDir = path.join(draftsRoot(root), slug);

  const currentFp = fingerprint(rule, 'rule');
  const nextVersion =
    priorLink?.version
      ? priorLink.base && priorLink.base !== currentFp
        ? suggestNextVersion(priorLink.version, 'patch')
        : priorLink.version
      : '1.0.0';

  const derivedFrom = parent
    ? {
        solution_id: parent.id,
        version: parent.version,
        constraint_map: { [constraintId]: parent.ruleId || rule.id },
      }
    : null;

  const whyParts = [
    rule.decisions ? cleanBlock(rule.decisions) : '',
    rule.landed?.summary ? cleanBlock(rule.landed.summary) : '',
  ].filter(Boolean);
  const whatParts = [
    cleanBlock(rule.content),
    rule.exceptions ? `${t('cli.rule.exceptions', { text: cleanBlock(rule.exceptions) })}` : '',
  ].filter(Boolean);

  const draft = writeDraft(draftDir, {
    solution_id: ownId,
    slug,
    version: nextVersion,
    presentation: {
      title: cleanBlock(rule.title),
      background_md: cleanBlock(rule.content).slice(0, 240),
      scenarios_md: rule.scope && rule.scope !== '.' ? `适用目录范围：${rule.scope}` : '',
    },
    summary: cleanBlock(rule.content).slice(0, 240),
    constraints: [
      {
        constraint_id: constraintId,
        title: cleanBlock(rule.title),
        why: whyParts.join('；') || '防止团队实现偏离既定工程边界与引发回归问题。',
        what: whatParts.join('\n\n'),
        scope: rule.scope || '.',
        trigger: rule.scope && rule.scope !== '.' ? `修改 ${rule.scope} 目录相关代码时` : '',
        requires_scaffold: false,
        requires_scaffold_reason: '',
        check_ids: [],
      },
    ],
    scaffolds: [],
    steps: [],
    checks: [],
    derived_from: derivedFrom,
    source_rule_ids: [rule.id],
  });

  return { draftDir, draft, priorLink, constraintId };
}

async function publishDraftWithAccount(root, rule, login, owner, draftDir, visibility, constraintId) {
  return identify(login, async (connection) => {
    if (!sameOwner(connection.owner, owner)) throw Error(t('cli.upload.changed'));
    if (connection.readOnly) throw Error(t('cli.upload.forbidden'));
    const { result } = await publishSolutionDraft(draftDir, {
      requestFn: connection.request,
      instance: owner.instance,
      visibility,
    });
    remember(
      root,
      owner.instance,
      rule,
      installed(rule, {
        id: result.solution_id,
        kind: 'rule',
        version: result.version,
        trace: { rule_id: constraintId ?? rule.id },
      }),
    );
    return `${result.address} · v${result.version}`;
  });
}

export async function autoPublish(root, rule, account) {
  const { login, owner } = account;
  const { draftDir, draft, priorLink, constraintId } = createRuleSolutionDraft(root, rule, owner);
  remember(root, owner.instance, rule, {
    ...priorLink,
    id: draft.payload.solution_id,
    ruleId: constraintId,
    kind: 'rule',
    pending: fingerprint(rule, 'rule'),
  });
  try {
    const id = await progress(t('cli.upload.sending'), () =>
      publishDraftWithAccount(root, rule, login, owner, draftDir, 'private', constraintId),
    );
    panel(t('cli.upload.done', { kind: t('cli.upload.solution'), title: draft.presentation.title }), [id], 'ok');
  } catch (error) {
    if (stopped(error)) throw error;
    panel(t('cli.versions.pending'), [clean(describeError(error))], 'warn');
  }
}

export async function uploadRule(root, rule) {
  const selection = await menu(t('cli.upload.title'), [
    choice('draft', t('cli.upload.draft'), t('cli.upload.draftHint')),
    choice('private', t('cli.upload.private'), t('cli.upload.privateHint')),
    choice('public', t('cli.upload.public'), t('cli.upload.publicHint')),
    choice('', t('cli.common.back')),
  ]);
  if (!selection) return false;

  if (selection === 'draft') {
    const { draftDir } = createRuleSolutionDraft(root, rule, null);
    panel(t('cli.upload.draftSaved'), [draftDir, t('cli.upload.draftGuide')], 'ok');
    return true;
  }

  const visibility = selection === 'public' ? 'public' : 'private';
  try {
    const login = currentLogin();
    const { owner, displayName, readOnly } = await progress(t('cli.upload.loading'), () =>
      identify(login, ({ owner, displayName, readOnly }) => ({ owner, displayName, readOnly })),
    );
    if (readOnly) throw Error(t('cli.upload.forbidden'));
    const { draftDir, constraintId } = createRuleSolutionDraft(root, rule, owner);
    const preview = buildPublishRequest(draftDir, { visibility });
    const label = visibility === 'public' ? t('cli.upload.public') : t('cli.upload.private');
    const c = preview.requestBody.payload.constraints[0];
    const lines = [
      `${preview.requestBody.presentation.title} (v${preview.requestBody.version})`,
      `ID: ${c.constraint_id}`,
      `Why: ${c.why}`,
      `What: ${c.what}`,
      ...preview.secretWarnings.map((w) => `${w.file}:${w.line} (${w.kind})`),
      t('cli.upload.scope'),
    ];
    const target = `${owner.instance} · ${clean(displayName)}`;
    clear();
    panel(t('cli.upload.preview', { kind: label }), lines, 'warn');
    const confirmKey = visibility === 'public' ? 'cli.upload.confirmPublic' : 'cli.upload.confirmPrivate';
    if (!(await confirm(`${target}\n${t(confirmKey)}`, { paged: true }))) return false;
    const id = await progress(t('cli.upload.sending'), () =>
      publishDraftWithAccount(root, rule, login, owner, draftDir, visibility, constraintId),
    );
    panel(t('cli.upload.done', { kind: label, title: preview.requestBody.presentation.title }), [target, id], 'ok');
  } catch (error) {
    if (stopped(error)) throw error;
    const message =
      error.status === 401 || ['notLoggedIn', 'memoryLost'].includes(error.code)
        ? t('repair.login')
        : error.status === 403
          ? t('cli.upload.forbidden')
          : clean(describeError(error));
    panel(t('cli.upload.failed'), [message], 'err');
  }
  return true;
}
