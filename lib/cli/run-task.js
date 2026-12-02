// 把一项任务交给 AI：选权限、执行、出错后让用户重试或换连接。
import { taskRoute, runTask } from '../task/session.js';
import { apply, change, json, read } from '../project/files.js';
import { isApiClient } from '../ai/api-client.js';
import { currentShell, menu, panel, question, tty } from '../ui/index.js';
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
  panel('AI 的操作权限', [
    'AI 会在项目里改文件、安装依赖、运行检查。',
    '完整权限下不再逐项询问，适合在 Git 管理的项目里使用，改动可以用 git diff 查看和撤回。',
  ]);
  const mode = await menu(
    '选择 AI 的操作权限',
    [
      choice('confirm', '逐项确认', accessLabels.confirm),
      choice('full', '完整权限', accessLabels.full),
    ],
    saved ?? 'confirm',
  );
  apply(root, [change(root, accessFile, json({ mode }))]);
  return mode;
}

async function toolConfirm(action) {
  if (!tty) return false;
  if (action.type === 'write') panel('写入 ' + action.path, [diffSummary(action)]);
  else panel('执行命令', [action.command]);
  const answer = await menu('允许这个操作？', [
    choice('yes', '允许'),
    choice('always', '本次全部允许'),
    choice('no', '拒绝'),
  ]);
  return answer === 'always' ? 'always' : answer === 'yes';
}

async function toolAsk({ question: text, context, options }) {
  panel('AI 需要你确认', [text, ...(context ? [context] : [])]);
  if (!options.length)
    return question('你的回答（直接回车让 AI 自己决定）', { optional: true });
  const picked = await menu('选择一个答案', [
    ...options.map((item, index) =>
      choice(String(index), item.label, item.description || undefined),
    ),
    choice('custom', '自己输入'),
    choice('skip', '让 AI 自己决定'),
  ]);
  if (picked === 'skip') return '';
  if (picked === 'custom') return question('你的回答', { optional: true });
  const item = options[Number(picked)];
  return item.label + (item.description ? '（' + item.description + '）' : '');
}

export function createAttempt({ root, values, credentials, sessionModels, connect }) {
  const { chooseModel, credentialChoices, handleCredential, prepareAI } = connect;

  const decide = async (rule) => {
    panel('AI 的方案 · ' + rule.title, [
      rule.content,
      ...(rule.decisions ? ['决定 · ' + rule.decisions] : []),
      ...(rule.exceptions ? ['例外 · ' + rule.exceptions] : []),
      ...stageLines(rule),
    ]);
    if (!tty || values.yes) return rule.stages;
    const action = await menu('拦截位置怎么定？', [
      choice('accept', '按 AI 的建议落实'),
      choice('adjust', '调整后落实', '逐个设置编写、提交、CI 的级别'),
      choice('cancel', '放弃', '项目文件还没有改动'),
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
        (access === 'full' ? '完整权限' : '逐项确认'),
    );
    panel('交给 ' + toolNames[ai], [
      route === 'claude-cli'
        ? '使用本机 Claude Code 在后台执行，过程显示在下方。'
        : '通过 API 执行，过程显示在下方。',
      route === 'claude-cli' && access !== 'full'
        ? '逐项确认模式下，后台的 Claude Code 可以改文件，执行命令会被拒绝。需要安装依赖或运行检查时，请改用完整权限。'
        : accessLabels[access],
    ]);
  };

  const finish = (ai, result) => {
    credentials.verified(ai);
    if (result.model) sessionModels.set(ai, result.model);
    if (typeof result.model === 'string' && !values.model)
      apply(root, [change(root, modelFile(ai), result.model)]);
    if (result.cancelled) {
      panel('已放弃', ['没有改动项目文件，也没有保存规则。']);
      return null;
    }
    panel('全部完成', receiptLines(result.receipt));
    for (const rule of result.receipt.rules)
      if (rule.status !== 'landed')
        panel(rule.title + ' · ' + statusLabels[rule.status], [
          ...(rule.error ? [rule.error] : []),
          '处理好之后在控制台选择「对齐」，或运行 aipart sync。',
        ]);
    return result;
  };

  // 返回 true 表示继续重试，false 表示用户取消。
  const recover = async (ai, error, model) => {
    panel('任务未完成', [
      error.message,
      ...(authError(error)
        ? []
        : ['AI 已经改过的文件保留在工作区，重试时 AI 会在此基础上继续。']),
    ]);
    const credential = credentialChoices(
      ai,
      isApiClient(ai) ? '重新输入 API Key' : '重新登录',
    );
    const action = await menu('接下来怎么做？', [
      ...(authError(error) ? credential : []),
      choice('retry', '重试'),
      choice('model', '选择其他模型'),
      ...(authError(error) ? [] : credential),
      choice('cancel', '取消'),
    ]);
    if (action === 'cancel') {
      panel('已取消', [
        '已经完成的步骤保留。下次运行同样的任务会从没完成的那一步继续。',
      ]);
      return false;
    }
    await handleCredential(ai, action);
    if (action === 'model') {
      const selection = await chooseModel(ai, model);
      if (selection.model) sessionModels.set(ai, selection.model);
    }
    return true;
  };

  return async function attempt(ai, type, description, { initial = false } = {}) {
    if (!tty && !values.yes) throw Error('非交互环境请加 --yes 确认 AI 的改动');
    for (;;) {
      let prepared;
      try {
        prepared = await prepareAI(ai, { initial });
      } catch (error) {
        if (!tty) throw error;
        panel('连接未完成', [error.message]);
        const next = await menu('接下来怎么做？', [
          ...credentialChoices(ai, '重新登录或输入 Key'),
          choice('cancel', '取消'),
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
