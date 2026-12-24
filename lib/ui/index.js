import { createPlainShell, phaseText } from './plain.js';

export const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);

let shell = createPlainShell({ interactive: tty });

export function useShell(next) {
  shell = next;
}
export const currentShell = () => shell;

export const menu = (message, choices, selected) =>
  shell.choose(message, choices, selected);
// 可以被后台结果打断重画的菜单：refresh() 后它会以 RefreshPrompt 结束。按行输出时就是普通菜单。
export const refreshableMenu = (message, choices, selected) =>
  shell.refreshableChoose
    ? shell.refreshableChoose(message, choices, selected)
    : shell.choose(message, choices, selected);
export const refresh = () => shell.refresh?.() ?? false;
export const refreshed = (error) => error?.name === 'RefreshPrompt';
export const searchableMenu = (message, choices) =>
  shell.search(message, choices);
// 带序号的列表：每项有 no，可以直接输入序号跳过去。按行输出时退回普通菜单。
export const numberedMenu = (message, choices) =>
  shell.numbered ? shell.numbered(message, choices) : shell.choose(message, choices);
export const multiple = (message, choices, options) =>
  shell.pick(message, choices, options);
export const question = (message, options) => shell.input(message, options);
export const secret = (message) => shell.secret(message);
export const confirm = (message, options) => shell.confirm(message, options);
export const heading = (title, detail) => shell.heading(title, detail);
// tone 可选：'ok' 成功、'err' 失败、'warn' 提醒，全屏界面用它给标题着色。
export const panel = (title, lines, tone) => shell.panel(title, lines, tone);
// kind 可选：tool、write、command、retry、done，全屏界面用它选时间线图标。
export const notify = (text, kind) => shell.notify(text, kind);
// 多步任务进入某一步：{ index（从 0 开始）, total, label, skipped }。
export const phase = (info) =>
  shell.phase ? shell.phase(info) : shell.notify(phaseText(info));
export const progress = (label, task) => shell.progress(label, task);
// AI 正在跑一个工具：{ id, name, path }。结束时 working(null)。界面显示已经跑了多久。
export const working = (info) => shell.working?.(info);
// 清空画面上的记录：开始新任务、回到控制台时调用。
export const clear = () => shell.clear?.();
export const suspend = (task) => shell.suspend(task);
