// 把一项任务交给 AI：选权限、执行、出错后让用户重试或换连接。
import { runTask } from '../task/session.js';
import { runRepair } from '../task/repair.js';
import { apply, change, json, read } from '../project/files.js';
import { isApiClient } from '../ai/api-client.js';
import { clear, currentShell, menu, panel, question, tty } from '../ui/index.js';
import {
  accessLabels,
  diffSummary,
  receiptLines,
  stageLines,
  stagesSummary,
  statusLabels,
  toolNames,
} from './format.js';
import { adjustStages, authError, choice, stopped } from './prompts.js';
import { printEvent } from './events.js';
import { modelFile } from './connect.js';
import { t } from '../i18n/index.js';

const accessFile = '@local/access.json';

export function savedAccess(root) {
  const value = JSON.parse(read(root, accessFile) ?? '{}').mode;
  return value === 'full' ? 'full' : value === 'confirm' ? 'confirm' : null;
}

export async function chooseAccess(root, values, { ask = false } = {}) {
  if (values['full-access']) return 'full';
  const saved = savedAccess(root);
  if (!tty) return saved ?? 'confirm';
  if (saved && !ask) return saved;
  panel(t('cli.permission.title'), t('cli.permission.intro'));
  const mode = await menu(
    t('cli.permission.choose'),
    [
      choice('confirm', t('cli.permission.confirmShort'), accessLabels.confirm),
      choice('full', t('cli.permission.fullShort'), accessLabels.full),
    ],
    saved ?? 'confirm',
  );
  apply(root, [change(root, accessFile, json({ mode }))]);
  return mode;
}

async function toolConfirm(action) {
  if (!tty) return false;
  if (action.type === 'write')
    panel(t('cli.action.write', { target: action.path }), [diffSummary(action)]);
  else panel(t('cli.action.runTitle'), [action.command]);
  const answer = await menu(t('cli.action.allow'), [
    choice('yes', t('cli.action.allowOnce')),
    choice('always', t('cli.action.allowAll')),
    choice('no', t('cli.action.deny')),
  ]);
  return answer === 'always' ? 'always' : answer === 'yes';
}

async function toolAsk({ question: text, context, options }) {
  panel(t('cli.ask.title'), [text, ...(context ? [context] : [])]);
  if (!options.length) return question(t('cli.ask.answerOrSkip'), { optional: true });
  const picked = await menu(t('cli.ask.pick'), [
    ...options.map((item, index) =>
      choice(String(index), item.label, item.description || undefined),
    ),
    choice('custom', t('cli.ask.custom')),
    choice('skip', t('cli.ask.skip')),
  ]);
  if (picked === 'skip') return '';
  if (picked === 'custom') return question(t('cli.ask.answer'), { optional: true });
  const item = options[Number(picked)];
  return item.description
    ? t('cli.ask.withDescription', { label: item.label, description: item.description })
    : item.label;
}

// 空闲时在后台复核基础文件的改动：不弹确认框、不提问，也不占用界面。
// 复核只读，失败时什么也不做，下次空闲再试；结论写进个人目录，控制台据此决定是否提示抹平差异。
export async function reviewInBackground({ root, ai, model, credentials }) {
  try {
    credentials.restore(ai);
    return await credentials.run(ai, () =>
      runTask(root, {
        ai,
        model,
        type: 'review',
        access: 'confirm',
        confirm: async () => false,
        askUser: undefined,
        onEvent: undefined,
      }),
    );
  } catch {
    return null;
  }
}

export function createAttempt({ root, values, credentials, sessionModels, connect }) {
  const { chooseModel, credentialChoices, handleCredential, prepareAI } = connect;

  // 选定拦截位置：按建议、逐个调整，或者放弃。
  const chooseStages = async (rule, account) => {
    if (account) panel(t('cli.versions.auto'), [account.label, t('cli.versions.scope')], 'warn');
    const action = await menu(t('cli.plan.where'), [
      choice('accept', t('cli.plan.accept')),
      choice('adjust', t('cli.plan.adjust'), t('cli.plan.adjustHint')),
      ...(account ? [choice('local', t('cli.versions.onlyLocal'))] : []),
      choice('cancel', t('cli.plan.cancel'), t('cli.plan.cancelHint')),
    ]);
    if (action === 'cancel') return null;
    if (account) account.publish = action !== 'local';
    return action === 'adjust' ? adjustStages(rule) : rule.stages;
  };

  const showProposal = (rule) =>
    panel(t('cli.plan.title', { title: rule.title }), [
      rule.content,
      ...(rule.decisions ? [t('cli.rule.decisions', { text: rule.decisions })] : []),
      ...(rule.exceptions ? [t('cli.rule.exceptions', { text: rule.exceptions })] : []),
      ...stageLines(rule),
    ]);

  // 规则改了哪些地方：只列出和原规则不同的字段。
  const differences = (existing, rule) => [
    ...(rule.content && rule.content !== existing.content
      ? [t('cli.match.diffContent', { before: existing.content, after: rule.content })]
      : []),
    ...(rule.scope && rule.scope !== existing.scope
      ? [t('cli.match.diffScope', { before: existing.scope, after: rule.scope })]
      : []),
    ...(JSON.stringify(rule.stages) !== JSON.stringify(existing.stages)
      ? [t('cli.match.diffStages', { before: stagesSummary(existing), after: stagesSummary(rule) })]
      : []),
  ];

  // 设计新规则后的决定。返回 null 放弃，{ redirect } 改去处理已有规则，{ mode, stages } 落实。
  const decide = async ({ rule, match, existing }, revision, account) => {
    const auto = !tty || values.yes;
    if (revision?.remote) {
      showProposal(rule);
      const stages = await chooseStages(rule);
      return stages ? { mode: 'update', stages } : null;
    }
    if (match.type === 'new' || !existing) {
      showProposal(rule);
      if (auto) return { mode: 'new', stages: rule.stages };
      const stages = await chooseStages(rule, account);
      return stages ? { mode: 'new', stages } : null;
    }
    const head = t('cli.match.existing', { no: existing.no, title: existing.title });
    const reason = match.reason ? [t('cli.match.reason', { text: match.reason })] : [];
    if (match.type === 'same') {
      panel(t('cli.match.sameTitle'), [head, ...reason, t('cli.rule.status', { text: statusLabels[existing.status] + (existing.enabled ? '' : t('cli.match.disabledSuffix')) })], 'warn');
      if (auto) return { redirect: 'same' };
      const options = !existing.enabled
        ? [choice('enable', t('cli.match.enable'))]
        : existing.status === 'landed'
          ? [choice('view', t('cli.match.view'))]
          : [choice('reland', t('cli.match.reland'))];
      const action = await menu(t('cli.common.next'), [
        ...options,
        choice('cancel', t('cli.plan.cancel'), t('cli.plan.cancelHint')),
        choice('add', t('cli.match.addAnyway'), t('cli.match.addAnywayHint')),
      ]);
      if (action === 'cancel') return null;
      if (action === 'add') {
        showProposal(rule);
        const stages = await chooseStages(rule, account);
        return stages ? { mode: 'new', stages } : null;
      }
      return { redirect: action };
    }
    if (match.type === 'update') {
      panel(t('cli.match.updateTitle'), [head, ...reason, ...differences(existing, rule)], 'warn');
      if (auto) return { mode: 'update', stages: rule.stages };
      const action = await menu(t('cli.common.next'), [
        choice('update', t('cli.match.update'), t('cli.match.updateHint')),
        choice('new', t('cli.match.separate'), t('cli.match.separateHint')),
        choice('cancel', t('cli.plan.cancel'), t('cli.plan.cancelHint')),
      ]);
      if (action === 'cancel') return null;
      showProposal(rule);
      const stages = await chooseStages(rule, account);
      return stages ? { mode: action, stages } : null;
    }
    // 冲突：和原规则相反，或者是给它开例外，需要人来定。
    panel(t('cli.match.conflictTitle'), [head, ...reason, t('cli.match.conflictBody', { content: rule.content })], 'err');
    if (auto) return { redirect: 'conflict' };
    const action = await menu(t('cli.common.next'), [
      choice('exception', t('cli.match.exception'), t('cli.match.exceptionHint')),
      choice('replace', t('cli.match.replace'), t('cli.match.replaceHint')),
      choice('cancel', t('cli.plan.cancel'), t('cli.plan.cancelHint')),
    ]);
    if (action === 'cancel') return null;
    if (action === 'exception') {
      if (!account) return { mode: 'exception', stages: existing.stages };
      const amended = { ...existing,
        exceptions: [existing.exceptions, rule.exceptions || rule.content].filter(Boolean).join('；'),
        decisions: [existing.decisions, rule.decisions].filter(Boolean).join('；') };
      showProposal(amended);
      const stages = await chooseStages(amended, account);
      return stages ? { mode: 'exception', stages } : null;
    }
    showProposal(rule);
    const stages = await chooseStages(rule, account);
    return stages ? { mode: 'replace', stages } : null;
  };

  const announce = (ai, model, access) => {
    currentShell().status?.(
      toolNames[ai] +
        (model ? ' · ' + model : '') +
        ' · ' +
        (access === 'full' ? t('cli.permission.fullShort') : t('cli.permission.confirmShort')),
    );
    // 工具、模型和权限已经显示在状态栏。逐项确认对 API 和本机 Claude Code 一样生效，不用再提醒。
  };

  const finish = (ai, result) => {
    credentials.verified(ai);
    if (result.model) sessionModels.set(ai, result.model);
    if (typeof result.model === 'string' && !values.model)
      apply(root, [change(root, modelFile(ai), result.model)]);
    if (result.cancelled) {
      panel(t('cli.finish.discarded'), [t('cli.finish.discardedBody')]);
      return null;
    }
    // 已有规则覆盖了这条约定：不新建，交给调用方去查看、启用或重新落实那条规则。
    if (result.redirect) {
      if (result.redirect === 'same' || result.redirect === 'conflict')
        panel(
          t(result.redirect === 'same' ? 'cli.match.keptSame' : 'cli.match.keptConflict'),
          [t('cli.match.existing', { no: result.existing.no, title: result.existing.title })],
          result.redirect === 'same' ? 'ok' : 'warn',
        );
      if (result.redirect === 'conflict' && (!tty || values.yes)) process.exitCode = 1;
      return { redirect: result.redirect, rule: result.existing };
    }
    panel(t(result.notSaved ? 'cli.versions.notSaved' : 'cli.finish.done'), receiptLines(result.receipt), result.notSaved || result.receipt.unfinished.length ? 'warn' : 'ok');
    for (const rule of result.receipt.rules)
      if (rule.status !== 'landed')
        panel(
          t('cli.finish.ruleTitle', { title: rule.title, status: statusLabels[rule.status] }),
          [...(rule.error ? [rule.error] : []), t('cli.finish.fixHint')],
          rule.status === 'failed' ? 'err' : undefined,
        );
    return result;
  };

  // 返回 true 表示继续重试，false 表示用户取消。
  const recover = async (ai, error, model) => {
    panel(
      t('cli.recover.title'),
      [error.message, ...(authError(error) ? [] : [t('cli.recover.kept')])],
      'err',
    );
    const credential = credentialChoices(
      ai,
      isApiClient(ai) ? t('cli.recover.reenterKey') : t('cli.recover.relogin'),
    );
    const action = await menu(t('cli.common.next'), [
      ...(authError(error) ? credential : []),
      choice('retry', t('cli.recover.retry')),
      choice('model', t('cli.recover.otherModel')),
      ...(authError(error) ? [] : credential),
      choice('cancel', t('cli.common.cancel')),
    ]);
    if (action === 'cancel') {
      panel(t('cli.common.cancelled'), [t('cli.recover.cancelledBody')]);
      return false;
    }
    await handleCredential(ai, action);
    if (action === 'model') {
      const selection = await chooseModel(ai, model);
      if (selection.model) sessionModels.set(ai, selection.model);
    }
    return true;
  };

  return async function attempt(ai, type, description, { initial = false, action, source, revision, account } = {}) {
    if (!tty && !values.yes) throw Error(t('cli.attempt.needYes'));
    const repair = type === 'repair' || type === 'repair-check';
    // 开始新任务时清掉之前的记录，画面只留这次任务的过程。
    clear();
    for (;;) {
      let prepared;
      try {
        prepared = await prepareAI(ai, { initial, verify: repair });
      } catch (error) {
        if (!tty || stopped(error)) throw error;
        panel(t('cli.attempt.connectFailed'), [error.message], 'err');
        const next = await menu(t('cli.common.next'), [
          ...credentialChoices(ai, t('cli.attempt.reloginOrKey')),
          choice('cancel', t('cli.common.cancel')),
        ]);
        if (!(await handleCredential(ai, next))) return null;
        continue;
      }
      if (!prepared) return null;
      const access = repair ? 'confirm' : await chooseAccess(root, values, { ask: initial });
      // 连接、登录、选模型时留下的提示到这里都用不上了，开始执行前清掉。
      clear();
      announce(ai, prepared.model, access);
      try {
        const execute = repair ? runRepair : runTask;
        const result = await credentials.run(ai, () =>
          execute(root, {
            ai,
            model: prepared.model,
            type,
            description,
            source,
            revision,
            publishing: account?.owner,
            action,
            access,
            confirm: toolConfirm,
            askUser: tty && !values.yes ? toolAsk : undefined,
            onEvent: printEvent,
            decide: (proposal) => decide(proposal, revision, account),
          }),
        );
        return finish(ai, result);
      } catch (error) {
        if (!tty || (repair && stopped(error))) throw error;
        if (!(await recover(ai, error, prepared.model))) return null;
      }
    }
  };
}
