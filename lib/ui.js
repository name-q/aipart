import { createPlainShell } from './ui/plain.js';

export const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);

let shell = createPlainShell({ interactive: tty });

export function useShell(next) {
  shell = next;
}
export const currentShell = () => shell;

export const menu = (message, choices, selected) =>
  shell.choose(message, choices, selected);
export const searchableMenu = (message, choices) =>
  shell.search(message, choices);
export const multiple = (message, choices, options) =>
  shell.pick(message, choices, options);
export const question = (message, options) => shell.input(message, options);
export const secret = (message) => shell.secret(message);
export const confirm = (message) => shell.confirm(message);
export const heading = (title, detail) => shell.heading(title, detail);
export const panel = (title, lines) => shell.panel(title, lines);
export const notify = (text) => shell.notify(text);
export const progress = (label, task) => shell.progress(label, task);
export const suspend = (task) => shell.suspend(task);

export const stagesLabels = {
  code: '编写',
  commit: '提交',
  ci: 'CI',
};
const statusLabels = {
  landed: '已落地',
  pending: '待落地',
  failed: '落地失败',
};
const levelLabels = { warn: '提醒', error: '阻断' };

export function ruleDetails(rule) {
  return [
    rule.content,
    ...(rule.decisions ? ['决定 · ' + rule.decisions] : []),
    ...(rule.exceptions ? ['例外 · ' + rule.exceptions] : []),
    '范围 · ' + rule.scope,
    '状态 · ' + (statusLabels[rule.status] ?? rule.status),
    ...(rule.error ? ['原因 · ' + rule.error] : []),
    ...Object.keys(stagesLabels).map(
      (key) =>
        stagesLabels[key] +
        ' · ' +
        (rule.enabled === false
          ? '已停用'
          : (levelLabels[rule.stages[key]] ?? '关闭')) +
        (rule.notes?.[key] ? '（' + rule.notes[key] + '）' : ''),
    ),
    ...(rule.landed?.summary ? ['实现 · ' + rule.landed.summary] : []),
    ...(rule.landed?.files?.length
      ? ['文件 · ' + rule.landed.files.join('、')]
      : []),
    ...(rule.landed?.verify ? ['验证 · ' + rule.landed.verify] : []),
  ];
}
