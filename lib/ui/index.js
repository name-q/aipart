import { createPlainShell } from './plain.js';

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
