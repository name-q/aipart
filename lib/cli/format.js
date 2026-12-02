// 命令行里的文字：标签、规则摘要、回执和改动说明。只拼字符串，不做交互。
import { stageNames } from '../project/rules.js';
import { databaseName, dataPrefix, localPrefix } from '../project/storage.js';

export const toolNames = {
  openai: 'OpenAI',
  claude: 'Claude Code',
  deepseek: 'DeepSeek',
};
export const stagesLabels = {
  code: '编写',
  commit: '提交',
  ci: 'CI',
};
export const statusLabels = {
  landed: '已落地',
  pending: '待落地',
  failed: '落地失败',
};
export const levelLabels = { warn: '提醒', error: '阻断', false: '关闭' };
export const accessLabels = {
  confirm: '写文件和执行命令前询问',
  full: '完整权限，不再询问',
};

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
    if (!stageNames.includes(stage)) throw Error('没有这个执行阶段：' + stage);
    if (![false, 'warn', 'error'].includes(level))
      throw Error('级别只能是 warn、error 或 off');
    next.stages[stage] = level;
  } else next.enabled = level !== false;
  next.status = 'pending';
  delete next.error;
  return next;
}

export function stagesSummary(rule) {
  if (rule.enabled === false) return '已停用';
  return stageNames
    .map((stage) => stagesLabels[stage] + '：' + levelOf(rule, stage))
    .join(' · ');
}

export function stageLines(rule) {
  if (rule.enabled === false) return ['已停用，项目里对应的检查已撤掉'];
  return stageNames.map(
    (stage) =>
      stagesLabels[stage] +
      ' · ' +
      (levelOf(rule, stage) === '关闭' ? '不拦截' : levelOf(rule, stage)) +
      (rule.notes?.[stage] ? '：' + rule.notes[stage] : ''),
  );
}

export function ruleDetails(rule) {
  return [
    rule.content,
    ...(rule.decisions ? ['决定 · ' + rule.decisions] : []),
    ...(rule.exceptions ? ['例外 · ' + rule.exceptions] : []),
    '范围 · ' + rule.scope,
    '状态 · ' + (statusLabels[rule.status] ?? rule.status),
    ...(rule.error ? ['原因 · ' + rule.error] : []),
    ...stageNames.map(
      (key) =>
        stagesLabels[key] +
        ' · ' +
        (rule.enabled === false ? '已停用' : levelOf(rule, key)) +
        (rule.notes?.[key] ? '（' + rule.notes[key] + '）' : ''),
    ),
    ...(rule.landed?.summary ? ['实现 · ' + rule.landed.summary] : []),
    ...(rule.landed?.files?.length
      ? ['文件 · ' + rule.landed.files.join('、')]
      : []),
    ...(rule.landed?.verify ? ['验证 · ' + rule.landed.verify] : []),
  ];
}

export function receiptLines(receipt) {
  return [
    ...receipt.rules.map(
      (rule) =>
        (rule.status === 'landed' ? '● ' : '○ ') +
        rule.title +
        ' · ' +
        stagesSummary(rule),
    ),
    ...(receipt.files.length ? ['改动 · ' + receipt.files.join('、')] : []),
    ...(receipt.archive ? ['项目档案已更新'] : []),
    ...receipt.unfinished.map((item) => '未完成 · ' + item),
  ];
}

export function diffSummary(action) {
  const lines = (text) => (text ? text.split('\n').length : 0);
  return action.before === null
    ? '新建文件，' + lines(action.after) + ' 行'
    : '原文件 ' + lines(action.before) + ' 行 → ' + lines(action.after) + ' 行';
}
