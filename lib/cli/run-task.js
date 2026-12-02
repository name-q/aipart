// 把一项任务交给 AI：选权限、执行、出错后让用户重试或换连接。
import { taskRoute, runTask } from '../task/session.js';
import { apply, change, json, read } from '../project/files.js';
import { isApiClient } from '../ai/api-client.js';
import { clear, currentShell, menu, panel, question, tty } from '../ui/index.js';
import {
  accessLabels,
  diffSummary,
  receiptLines,
  stageLines,
  statusLabels,
  toolNames,
} from './format.js';
import { adjustStages, authError, choice } from './prompts.js';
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

export function createAttempt({ root, values, credentials, sessionModels, connect }) {
  const { chooseModel, credentialChoices, handleCredential, prepareAI } = connect;

  const decide = async (rule) => {
    panel(t('cli.plan.title', { title: rule.title }), [
      rule.content,
      ...(rule.decisions ? [t('cli.rule.decisions', { text: rule.decisions })] : []),
      ...(rule.exceptions ? [t('cli.rule.exceptions', { text: rule.exceptions })] : []),
      ...stageLines(rule),
    ]);
    if (!tty || values.yes) return rule.stages;
    const action = await menu(t('cli.plan.where'), [
      choice('accept', t('cli.plan.accept')),
      choice('adjust', t('cli.plan.adjust'), t('cli.plan.adjustHint')),
      choice('cancel', t('cli.plan.cancel'), t('cli.plan.cancelHint')),
    ]);
    if (action === 'cancel') return null;
    return action === 'adjust' ? adjustStages(rule) : rule.stages;
  };

  const announce = (ai, model, access) => {
    const route = taskRoute(ai);
    currentShell().status?.(
      toolNames[ai] +
        (model ? ' · ' + model : '') +
        ' · ' +
        (access === 'full' ? t('cli.permission.fullShort') : t('cli.permission.confirmShort')),
    );
    // 工具、模型和权限已经显示在状态栏，这里只在会影响结果时提醒一句。
    if (route === 'claude-cli' && access !== 'full')
      panel(t('cli.announce.title', { tool: toolNames[ai] }), [t('cli.announce.claudeConfirm')], 'warn');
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
    panel(t('cli.finish.done'), receiptLines(result.receipt), 'ok');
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

  return async function attempt(ai, type, description, { initial = false, action } = {}) {
    if (!tty && !values.yes) throw Error(t('cli.attempt.needYes'));
    // 开始新任务时清掉之前的记录，画面只留这次任务的过程。
    clear();
    for (;;) {
      let prepared;
      try {
        prepared = await prepareAI(ai, { initial });
      } catch (error) {
        if (!tty) throw error;
        panel(t('cli.attempt.connectFailed'), [error.message], 'err');
        const next = await menu(t('cli.common.next'), [
          ...credentialChoices(ai, t('cli.attempt.reloginOrKey')),
          choice('cancel', t('cli.common.cancel')),
        ]);
        if (!(await handleCredential(ai, next))) return null;
        continue;
      }
      if (!prepared) return null;
      const access = await chooseAccess(root, values, { ask: initial });
      announce(ai, prepared.model, access);
      try {
        const result = await credentials.run(ai, () =>
          runTask(root, {
            ai,
            model: prepared.model,
            type,
            description,
            action,
            access,
            confirm: toolConfirm,
            askUser: tty && !values.yes ? toolAsk : undefined,
            onEvent: printEvent,
            decide,
          }),
        );
        return finish(ai, result);
      } catch (error) {
        if (!tty) throw error;
        if (!(await recover(ai, error, prepared.model))) return null;
      }
    }
  };
}
