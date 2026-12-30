// 交互控制台：查看、新增、启停规则，切换工具和权限。
import { apply } from '../project/files.js';
import { deleteRule, rules, saveRule, snapshot, stageNames } from '../project/rules.js';
import { originalForLegacyImport } from '../platform/bundle.js';
import { packages } from '../project/packages.js';
import {
  clear,
  currentShell,
  heading,
  menu,
  numberedMenu,
  panel,
  refresh,
  refreshableMenu,
  refreshed,
} from '../ui/index.js';
import {
  accessLabels,
  levelLabels,
  ruleDetails,
  setLevel,
  stagesLabels,
  statusLabels,
  toolNames,
} from './format.js';
import { backed, chooseAgent, choice, stopped } from './prompts.js';
import { chooseAccess, savedAccess } from './run-task.js';
import { autoPublish, uploadRule } from './upload.js';
import { checkVersions } from './rule-sync.js';
import { t } from '../i18n/index.js';

function showStatus(root, state, reviewing = false) {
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
    }) +
      (['drift', 'outdated'].includes(state.archive.state)
        ? t('cli.dash.stale')
        : state.archive.state === 'review' && reviewing
          ? t('cli.dash.reviewing')
          : ''),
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

// 规则列表带序号，序号右对齐；可以直接输入序号跳过去。
function pickRule(state, versions) {
  const pad = String(Math.max(0, ...state.rules.map((rule) => rule.no))).length;
  return numberedMenu(t('cli.dash.pickRule'), [
    ...state.rules.map((rule) => ({
      ...choice(
        rule.id,
        String(rule.no).padStart(pad) +
          '  ' +
          (rule.enabled ? '●  ' : '○  ') +
          rule.title +
          (rule.status === 'landed' ? '' : ' · ' + statusLabels[rule.status]) +
          (versions ? ' · ' + (versions.get(rule.id)?.map((item) => item.text).join(' · ') || t('cli.versions.local')) : ''),
        rule.scope === '.' ? undefined : t('cli.dash.scope', { scope: rule.scope }),
      ),
      no: rule.no,
    })),
    choice('', t('cli.common.back')),
  ]);
}

// 旧版重复导入只产生过指引文件，不能让 AI 撤掉原规则的检查。
async function removeRule(root, rule, original) {
  panel(t('cli.dash.deleteTitle', { no: rule.no, title: rule.title }), [
    original ? t('cli.dash.duplicateBody', { keep: original.no, remove: rule.no }) : t('cli.dash.deleteBody'),
    ...(rule.status === 'landed' ? [] : [t('cli.dash.deletePending')]),
  ], 'warn');
  const sure = await menu(t('cli.dash.deleteConfirm'), [
    choice('no', t('cli.common.cancel')),
    choice('yes', t(original ? 'cli.dash.deleteDuplicate' : 'cli.dash.delete')),
  ]);
  if (sure !== 'yes') return false;
  const edits = deleteRule(root, rule);
  if (original) {
    const local = rules(root);
    const current = local.find((item) => item.id === rule.id);
    if (!current || originalForLegacyImport(current, local)?.id !== original.id)
      throw Error(t('project.rule.changed'));
  }
  apply(root, edits);
  panel(t('cli.dash.deleted', { no: rule.no, title: rule.title }), [], 'ok');
  return true;
}

// 返回调整后的规则；没有变化或用户返回时为 null。
// 返回 'delete' 表示用户要删除这条（只有停用的规则才有这一项）。
async function adjustRule(rule) {
  const stage = await menu(t('cli.rule.heading', { no: rule.no, title: rule.title }), [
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
    ...(rule.enabled ? [] : [choice('delete', t('cli.dash.delete'), t('cli.dash.deleteHint'))]),
    choice('', t('cli.common.back')),
  ]);
  if (!stage) return null;
  if (stage === 'delete') return 'delete';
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

// 基础文件变了还没复核时，趁用户在菜单上停着，在后台让 AI 复核。同一批改动只复核一次；
// 复核完收起菜单重画，结论是 drift 时才出现「抹平差异」。
function startReview(root, state, background, running) {
  if (!background || !state.ai || state.archive.state !== 'review') return running;
  const key = state.archive.changed.join('\n');
  if (running?.key === key) return running;
  const task = { key, done: false };
  task.promise = background(state.ai).finally(() => {
    task.done = true;
    refresh();
  });
  return task;
}

export async function dashboard({ root, values, commands, background, bridgeError, inbox }) {
  // AI 任务的结果留到下一次操作前；其余情况每次回到控制台都从干净的画面开始。
  let keep = false;
  let review = null;
  for (;;) {
    if (!keep) clear();
    keep = false;
    const state = snapshot(root);
    review = startReview(root, state, background, review);
    showStatus(root, state, Boolean(review && !review.done));
    if (bridgeError) {
      panel(t('cli.main.bridgeFailed'), [bridgeError], 'warn');
      bridgeError = null;
    }
    let action;
    try {
      action = inbox?.pending ? 'incoming' : await refreshableMenu(t('cli.dash.next'), [
      choice('view', t('cli.dash.view'), t('cli.dash.viewHint')),
      choice('packages', t('cli.packages.title')),
      choice('add', t('cli.dash.add'), t('cli.dash.addHint')),
      choice('toggle', t('cli.dash.toggle'), t('cli.dash.toggleHint')),
      choice('repair', t('repair.title'), t('repair.hint')),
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
    } catch (error) {
      if (refreshed(error)) continue;
      throw error;
    }
    if (action === 'quit') return;
    // 后台复核还没完就开始别的 AI 任务时，先等它结束，免得两个任务同时改档案。
    if (review && !review.done && ['add', 'incoming', 'sync', 'toggle', 'repair'].includes(action)) await review.promise;
    clear();
    keep = ['add', 'incoming', 'sync', 'repair'].includes(action);
    try {
      if (action === 'incoming') {
        const request = inbox.pending;
        inbox.pending = null;
        await commands.incoming(request);
      }
      if (action === 'add') await commands.ask('');
      if (action === 'packages') {
        const entries = packages(root);
        const picked = await menu(t('cli.packages.title'), [
          ...entries.map((entry, index) => choice(String(index), `${entry.name} · ${t('cli.packages.' + entry.kind)} · ${statusLabels[entry.status]}`, entry.id)),
          choice('', t('cli.common.back')),
        ]);
        if (picked !== '') {
          const entry = entries[Number(picked)];
          panel(entry.name, [
            `ID · ${entry.id}`, t('cli.packages.' + entry.kind), entry.instance,
            t('cli.packages.version', { version: entry.version ?? '—' }),
            t('cli.packages.requested', { version: entry.requestedVersion ?? '—' }),
            ...(entry.localRuleId ? [t('cli.rule.id', { id: entry.localRuleId })] : []),
            t('cli.rule.status', { text: statusLabels[entry.status] }),
            ...(entry.error ? [entry.error] : []),
          ].filter(Boolean));
          await menu(t('cli.common.next'), [choice('', t('cli.common.back'))]);
        }
      }
      if (action === 'repair') await commands.repair();
      if (action === 'switch') await commands.select(await chooseAgent(state.ai));
      if (action === 'sync') await commands.sync();
      if (action === 'access') await chooseAccess(root, values, { ask: true });
      if (action === 'view' || action === 'toggle') {
        const versions = action === 'view' ? await checkVersions(root, state.rules, values.offline) : null;
        const id = await pickRule(state, versions);
        if (!id) continue;
        const rule = state.rules.find((item) => item.id === id);
        if (action === 'view') {
          const original = originalForLegacyImport(rule, state.rules);
          const links = versions.get(id) ?? [];
          for (;;) {
            clear();
            panel(t('cli.rule.heading', { no: rule.no, title: rule.title }), [
              ...ruleDetails(rule), ...links.map((item) => `${item.text} · ${item.link.id}`),
            ]);
            const next = await menu(t('cli.dash.details'), [
              ...links.filter((item) => item.newer).map((item) => choice(`update:${item.link.id}`,
                t('cli.versions.update', { version: item.remote.version }), `${item.text} · ${item.link.id}`)),
              choice('modify', t('cli.versions.modify')),
              ...(links.some((item) => item.retry) && rule.status === 'landed' ? [choice('retry', t('cli.versions.retry'))] : []),
              ...(values.offline ? [] : [choice('upload', t('cli.upload.title'))]),
              ...(original ? [choice('deduplicate', t('cli.dash.deleteDuplicate'))] : []),
              choice('back', t('cli.dash.backToDashboard')),
            ]);
            if (next === 'modify' || next?.startsWith('update:') || next === 'retry') {
              keep = true;
              await review?.promise;
              if (next === 'modify') await commands.modify(rule);
              else if (next === 'retry') await autoPublish(root, rule, links.find((item) => item.retry));
              else await commands.update(rule, links.find((item) => next === `update:${item.link.id}`));
              break;
            }
            if (original && next === 'deduplicate') {
              keep = await removeRule(root, rule, original);
              if (keep) break;
              continue;
            }
            if (next !== 'upload') break;
            keep = await uploadRule(root, rule);
            if (keep) break;
          }
          continue;
        }
        const next = await adjustRule(rule);
        if (!next) continue;
        if (next === 'delete') {
          keep = await removeRule(root, rule);
          continue;
        }
        apply(root, [saveRule(root, next, rule)]);
        keep = true;
        const change =
          rule.enabled !== next.enabled ? (next.enabled ? 'enable' : 'disable') : 'adjust';
        // 选了工具时直接交给 AI，步骤名会写明是启用、停用还是调整，不再单独提示「已保存」。
        if (state.ai) await commands.land(next.id, change);
        else panel(t('cli.dash.pendingTitle'), [t('cli.dash.pendingBody')]);
      }
    } catch (error) {
      // 在某个操作里按 esc 回到控制台，不退出程序。
      if (backed(error)) {
        keep = false;
        continue;
      }
      if (stopped(error)) throw error;
      panel(t('cli.dash.failed'), [error.message], 'err');
    }
  }
}
