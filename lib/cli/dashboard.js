// 交互控制台：查看、新增、启停规则，切换工具和权限。
import { apply } from '../project/files.js';
import { saveRule, snapshot, stageNames } from '../project/rules.js';
import { clear, currentShell, heading, menu, panel } from '../ui/index.js';
import {
  accessLabels,
  levelLabels,
  ruleDetails,
  setLevel,
  stagesLabels,
  stagesSummary,
  statusLabels,
  toolNames,
} from './format.js';
import { chooseAgent, choice, stopped } from './prompts.js';
import { chooseAccess, savedAccess } from './run-task.js';
import { t } from '../i18n/index.js';

function showStatus(root, state) {
  const enabled = state.rules.filter((rule) => rule.enabled);
  currentShell().clearSteps?.();
  currentShell().status?.(
    t('cli.dash.status', {
      tool: toolNames[state.ai] ?? t('cli.dash.noTool'),
      access:
        savedAccess(root) === 'full'
          ? t('cli.permission.fullShort')
          : t('cli.permission.confirmShort'),
      enabled: enabled.length,
      total: state.rules.length,
    }) + (state.issues.length ? t('cli.dash.statusIssues', { count: state.issues.length }) : ''),
  );
  heading(
    t('cli.dash.title'),
    t('cli.dash.detail', {
      tool: toolNames[state.ai] ?? t('cli.dash.chooseTool'),
      enabled: enabled.length,
      total: state.rules.length,
    }) + (state.archive.state === 'stale' ? t('cli.dash.stale') : ''),
  );
  // 控制台只列出要处理的事项，落地失败的原因在规则详情里看，不在这里展开。
  if (state.issues.length) panel(t('cli.dash.issues'), compactIssues(state), 'warn');
}

function compactIssues(state) {
  const long = new Map(
    state.rules
      .filter((rule) => rule.status === 'failed' && rule.error)
      .map((rule) => [t('project.issues.failed', { title: rule.title, error: rule.error }), rule]),
  );
  return state.issues.map((issue) =>
    long.has(issue) ? t('project.issues.failed', { title: long.get(issue).title }) : issue,
  );
}

function pickRule(state) {
  return menu(t('cli.dash.pickRule'), [
    ...state.rules.map((rule) =>
      choice(
        rule.id,
        (rule.enabled ? '●  ' : '○  ') +
          rule.title +
          (rule.status === 'landed' ? '' : ' · ' + statusLabels[rule.status]),
        rule.scope === '.' ? undefined : t('cli.dash.scope', { scope: rule.scope }),
      ),
    ),
    choice('', t('cli.common.back')),
  ]);
}

// 返回调整后的规则；没有变化或用户返回时为 null。
async function adjustRule(rule) {
  const stage = await menu(t('cli.dash.adjustScope'), [
    choice('all', rule.enabled ? t('cli.dash.disableAll') : t('cli.dash.enableAll')),
    ...stageNames.map((key) =>
      choice(
        key,
        t('cli.dash.stageCurrent', {
          stage: stagesLabels[key],
          level: levelLabels[rule.stages[key] ?? false],
        }),
      ),
    ),
    choice('', t('cli.common.back')),
  ]);
  if (!stage) return null;
  if (stage === 'all') return setLevel(rule, undefined, rule.enabled ? false : 'warn');
  const level = await menu(
    t('cli.dash.chooseLevel', { stage: stagesLabels[stage] }),
    [
      choice('warn', levelLabels.warn),
      choice('error', levelLabels.error),
      choice('off', levelLabels.off),
    ],
    rule.stages[stage] || 'off',
  );
  const value = level === 'off' ? false : level;
  if ((rule.stages[stage] ?? false) === value) {
    panel(t('cli.dash.noChange'), [
      t('cli.dash.alreadyLevel', { stage: stagesLabels[stage], level: levelLabels[value] }),
    ]);
    return null;
  }
  return setLevel(rule, stage, value);
}

export async function dashboard({ root, values, commands }) {
  // AI 任务的结果留到下一次操作前；其余情况每次回到控制台都从干净的画面开始。
  let keep = false;
  for (;;) {
    if (!keep) clear();
    keep = false;
    const state = snapshot(root);
    showStatus(root, state);
    const action = await menu(t('cli.dash.next'), [
      choice('view', t('cli.dash.view'), t('cli.dash.viewHint')),
      choice('add', t('cli.dash.add'), t('cli.dash.addHint')),
      choice('toggle', t('cli.dash.toggle'), t('cli.dash.toggleHint')),
      ...(state.issues.length
        ? [choice('sync', t('cli.dash.sync'), t('cli.dash.syncHint'))]
        : []),
      choice('switch', t('cli.main.switchTool'), t('cli.dash.switchHint')),
      choice(
        'access',
        t('cli.dash.access'),
        t('cli.dash.accessHint', { access: accessLabels[savedAccess(root) ?? 'confirm'] }),
      ),
      choice('quit', t('cli.dash.quit')),
    ]);
    if (action === 'quit') return;
    clear();
    keep = ['add', 'sync'].includes(action);
    try {
      if (action === 'add') await commands.ask('');
      if (action === 'switch') await commands.select(await chooseAgent(state.ai));
      if (action === 'sync') await commands.sync();
      if (action === 'access') await chooseAccess(root, values, { ask: true });
      if (action === 'view' || action === 'toggle') {
        const id = await pickRule(state);
        if (!id) continue;
        const rule = state.rules.find((item) => item.id === id);
        if (action === 'view') {
          panel(rule.title, ruleDetails(rule));
          await menu(t('cli.dash.details'), [choice('back', t('cli.dash.backToDashboard'))]);
          continue;
        }
        const next = await adjustRule(rule);
        if (!next) continue;
        apply(root, [saveRule(root, next, rule)]);
        panel(
          t('cli.dash.saved'),
          [
            rule.title + ' · ' + (next.enabled ? stagesSummary(next) : t('cli.rule.disabled')),
            t('cli.dash.savedNext'),
          ],
          'ok',
        );
        keep = true;
        if (state.ai) await commands.land(next.id);
        else panel(t('cli.dash.pendingTitle'), [t('cli.dash.pendingBody')]);
      }
    } catch (error) {
      if (stopped(error)) throw error;
      panel(t('cli.dash.failed'), [error.message], 'err');
    }
  }
}
