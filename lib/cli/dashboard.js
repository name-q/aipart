// 交互控制台：查看、新增、启停规则，切换工具和权限。
import { apply } from '../project/files.js';
import { saveRule, snapshot, stageNames } from '../project/rules.js';
import { currentShell, heading, menu, panel } from '../ui/index.js';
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

function showStatus(root, state) {
  const enabled = state.rules.filter((rule) => rule.enabled);
  currentShell().clearSteps?.();
  currentShell().status?.(
    (toolNames[state.ai] ?? '未选择工具') +
      ' · ' +
      (savedAccess(root) === 'full' ? '完整权限' : '逐项确认') +
      ' · ' +
      enabled.length +
      '/' +
      state.rules.length +
      ' 启用' +
      (state.issues.length ? ' · ' + state.issues.length + ' 项需要处理' : ''),
  );
  heading(
    '项目控制台',
    (toolNames[state.ai] ?? '请选择工具') +
      '  ·  ' +
      enabled.length +
      '/' +
      state.rules.length +
      ' 条规则启用' +
      (state.archive.state === 'stale' ? '  ·  档案已过期' : ''),
  );
  if (state.issues.length) panel('需要处理', state.issues);
}

function pickRule(state) {
  return menu('选择规则', [
    ...state.rules.map((rule) =>
      choice(
        rule.id,
        (rule.enabled ? '●  ' : '○  ') +
          rule.title +
          (rule.status === 'landed' ? '' : ' · ' + statusLabels[rule.status]),
        rule.scope === '.' ? undefined : '范围 ' + rule.scope,
      ),
    ),
    choice('', '返回'),
  ]);
}

// 返回调整后的规则；没有变化或用户返回时为 null。
async function adjustRule(rule) {
  const stage = await menu('选择要调整的范围', [
    choice('all', rule.enabled ? '停用整条规则' : '启用整条规则'),
    ...stageNames.map((key) =>
      choice(
        key,
        stagesLabels[key] + ' · 当前' + levelLabels[rule.stages[key] ?? false],
      ),
    ),
    choice('', '返回'),
  ]);
  if (!stage) return null;
  if (stage === 'all') return setLevel(rule, undefined, rule.enabled ? false : 'warn');
  const level = await menu(
    '选择 ' + stagesLabels[stage] + ' 的级别',
    [choice('warn', '提醒'), choice('error', '阻断'), choice('off', '关闭')],
    rule.stages[stage] || 'off',
  );
  const value = level === 'off' ? false : level;
  if ((rule.stages[stage] ?? false) === value) {
    panel('没有变化', [stagesLabels[stage] + ' 已经是' + levelLabels[value]]);
    return null;
  }
  return setLevel(rule, stage, value);
}

export async function dashboard({ root, values, commands }) {
  for (;;) {
    const state = snapshot(root);
    showStatus(root, state);
    const action = await menu('下一步', [
      choice('view', '查看规则', '约定、拦截位置和落地记录'),
      choice('add', '新增规则', '用一句话描述约定，交给 AI 落实'),
      choice('toggle', '启用或停用', '调整整条规则或其中一个执行阶段'),
      ...(state.issues.length
        ? [choice('sync', '对齐', '让 AI 核对项目并处理待落地的规则')]
        : []),
      choice('switch', '切换工具', '使用另一款工具继续'),
      choice('access', 'AI 权限', '当前：' + accessLabels[savedAccess(root) ?? 'confirm']),
      choice('quit', '退出'),
    ]);
    if (action === 'quit') return;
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
          await menu('规则详情', [choice('back', '返回控制台')]);
          continue;
        }
        const next = await adjustRule(rule);
        if (!next) continue;
        apply(root, [saveRule(root, next, rule)]);
        panel('已保存', [
          rule.title + ' · ' + (next.enabled ? stagesSummary(next) : '已停用'),
          '接下来让 AI 修改项目里对应的检查。',
        ]);
        if (state.ai) await commands.land(next.id);
        else panel('待落地', ['选择工具后运行 aipart sync 让 AI 落实。']);
      }
    } catch (error) {
      if (stopped(error)) throw error;
      panel('操作未完成', [error.message]);
    }
  }
}
