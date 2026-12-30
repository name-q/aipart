// 命令行里的文字：标签、规则摘要、回执和改动说明。只拼字符串，不做交互。
import { stripVTControlCharacters } from 'node:util';
import { stageNames } from '../project/rules.js';
import { databaseName, dataPrefix, localPrefix } from '../project/storage.js';
import { t } from '../i18n/index.js';

export const toolNames = {
  openai: 'OpenAI',
  claude: 'Claude Code',
  deepseek: 'DeepSeek',
};
// 标签在用到时才取词，界面语言在 main() 里才确定。
// 未知的键返回 undefined，调用处可以用 ?? 回退到原值。
const labels = (prefix, alias = {}) =>
  new Proxy(
    {},
    {
      get(_, key) {
        if (typeof key !== 'string') return undefined;
        const name = prefix + '.' + (alias[key] ?? key);
        const text = t(name);
        return text === name ? undefined : text;
      },
    },
  );
export const stagesLabels = labels('cli.stage');
export const statusLabels = labels('cli.status');
export const levelLabels = labels('cli.level', { false: 'off' });
export const accessLabels = labels('cli.access');

const levelOf = (rule, stage) => levelLabels[rule.stages[stage] ?? false];

export function changedFiles(edits) {
  return [
    ...new Set(
      edits
        .filter((e) => e.before !== e.after && !e.name.startsWith(localPrefix))
        .map((e) => (e.name.startsWith(dataPrefix) ? databaseName : e.name)),
    ),
  ];
}

export function setLevel(item, stage, level) {
  const next = structuredClone(item);
  if (stage) {
    if (!stageNames.includes(stage)) throw Error(t('cli.rule.badStage', { stage }));
    if (![false, 'warn', 'error'].includes(level))
      throw Error(t('cli.rule.badLevel'));
    next.stages[stage] = level;
  } else next.enabled = level !== false;
  next.status = 'pending';
  delete next.error;
  return next;
}

export function stagesSummary(rule) {
  if (rule.enabled === false) return t('cli.rule.disabled');
  return stageNames
    .map((stage) =>
      t('cli.rule.stageLevel', { stage: stagesLabels[stage], level: levelOf(rule, stage) }),
    )
    .join(' · ');
}

export function stageLines(rule) {
  if (rule.enabled === false) return [t('cli.rule.disabledLine')];
  return stageNames.map(
    (stage) =>
      t('cli.rule.stageLine', {
        stage: stagesLabels[stage],
        level: (rule.stages[stage] ?? false) === false ? t('cli.level.none') : levelOf(rule, stage),
      }) + (rule.notes?.[stage] ? t('cli.rule.noteColon', { note: rule.notes[stage] }) : ''),
  );
}

export const clean = (s) => stripVTControlCharacters(String(s ?? '')).replace(/[\p{Cc}\u202a-\u202e\u2066-\u2069]/gu, ' ');

export function ruleDetails(rule) {
  return [
    t('cli.rule.id', { id: rule.id }),
    ...(rule.sourceIds?.length ? [t('cli.rule.sourceIds', { ids: rule.sourceIds.join(', ') })] : []),
    rule.content,
    ...(rule.decisions ? [t('cli.rule.decisions', { text: rule.decisions })] : []),
    ...(rule.exceptions ? [t('cli.rule.exceptions', { text: rule.exceptions })] : []),
    t('cli.rule.scope', { text: rule.scope }),
    t('cli.rule.status', { text: statusLabels[rule.status] ?? rule.status }),
    ...(rule.error ? [t('cli.rule.reason', { text: rule.error })] : []),
    ...stageNames.map(
      (key) =>
        t('cli.rule.stageLine', {
          stage: stagesLabels[key],
          level: rule.enabled === false ? t('cli.rule.disabled') : levelOf(rule, key),
        }) + (rule.notes?.[key] ? t('cli.rule.noteParen', { note: rule.notes[key] }) : ''),
    ),
    ...(rule.landed?.summary
      ? [t('cli.rule.implementation', { text: rule.landed.summary })]
      : []),
    ...(rule.landed?.files?.length
      ? [t('cli.rule.files', { text: rule.landed.files.join(t('cli.common.listSep')) })]
      : []),
    ...(rule.landed?.verify ? [t('cli.rule.verify', { text: rule.landed.verify })] : []),
  ];
}

export function receiptLines(receipt) {
  return [
    ...(receipt.summary ? [receipt.summary] : []),
    ...receipt.rules.map(
      (rule) =>
        (rule.status === 'landed' ? '● ' : '○ ') +
        rule.title +
        ' · ' +
        stagesSummary(rule),
    ),
    ...(receipt.files.length
      ? [t('cli.receipt.changes', { files: receipt.files.join(t('cli.common.listSep')) })]
      : []),
    ...(receipt.archive ? [t('cli.receipt.archive')] : []),
    ...receipt.unfinished.map((item) => t('cli.receipt.unfinished', { item })),
  ];
}

export function diffSummary(action) {
  const lines = (text) => (text ? text.split('\n').length : 0);
  return action.before === null
    ? t('cli.diff.created', { lines: lines(action.after) })
    : t('cli.diff.changed', { before: lines(action.before), after: lines(action.after) });
}
