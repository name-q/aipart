// 非交互环境与 inquirer 交互环境共用的界面实现。
// 业务代码只通过 shell 接口和界面交流，后续替换成全屏界面时不用改业务。
import { styleText as style } from 'node:util';
import { t } from '../i18n/index.js';

// 和全屏界面一致：提示符和选中项用 logo 的橙色。终端不支持颜色时 styleText 自动不着色。
const orange = (text) => (process.stdout.hasColors?.(256) ? '\x1b[38;5;214m' + text + '\x1b[39m' : style('yellow', text));
const theme = {
  prefix: { idle: orange('◆'), done: style('green', '✓') },
  style: { highlight: orange },
  helpMode: 'always',
};

// 步骤行的文字，按行输出时和全屏界面的时间线共用。
export const phaseText = ({ index, total, label, skipped }) =>
  '\n' +
  (skipped ? '✓ ' : '▸ ') +
  t('ui.step', { index: index + 1, total, label }) +
  (skipped ? t('ui.stepSkipped') : '');

export function createPlainShell({ interactive, write = console.log } = {}) {
  let refreshController;
  async function prompts() {
    if (!interactive)
      throw Error(t('ui.needTerminal'));
    return import('@inquirer/prompts');
  }
  const line = (text = '') => {
    if (interactive) return write(text);
    for (const part of String(text).replace(/\x1b\[[0-9;]*m/g, '').split('\n'))
      if (part.trim()) write('[aipart] ' + part.replace(/^\s{2}/, ''));
  };
  return {
    interactive,
    refresh() {
      if (!refreshController || refreshController.signal.aborted) return false;
      refreshController.abort();
      return true;
    },
    async refreshableChoose(message, choices, selected) {
      const { select } = await prompts();
      refreshController = new AbortController();
      const { signal } = refreshController;
      try {
        return await select({ message, choices, default: selected, theme }, { signal });
      } catch (error) {
        if (signal.aborted) throw Object.assign(Error('refresh'), { name: 'RefreshPrompt' });
        throw error;
      } finally {
        refreshController = null;
      }
    },
    async choose(message, choices, selected) {
      return (await prompts()).select({
        message,
        choices,
        default: selected,
        theme,
      });
    },
    async search(message, choices) {
      return (await prompts()).search({
        message,
        theme,
        source: (term) => {
          const query = (term ?? '').trim().toLowerCase();
          return choices.filter((choice) =>
            [choice.name, choice.description ?? ''].some((text) =>
              text.toLowerCase().includes(query),
            ),
          );
        },
      });
    },
    async pick(message, choices, { required = true } = {}) {
      return (await prompts()).checkbox({
        message,
        choices,
        theme,
        required,
        instructions: t('ui.pickInstructions'),
      });
    },
    async input(message, { optional = false } = {}) {
      return (await prompts()).input({
        message,
        theme,
        validate: (answer) =>
          optional || Boolean(answer.trim()) || t('ui.required'),
      });
    },
    async secret(message) {
      return (await prompts()).password({ message, mask: '*', theme });
    },
    async confirm(message) {
      return (await prompts()).confirm({ message, default: false, theme });
    },
    heading(title, detail) {
      if (!interactive) {
        line(title + (detail ? ' · ' + detail : ''));
        return;
      }
      line(
        '\n' + style(['bold', 'cyan'], '◆ aipart') + '  ' + style('bold', title),
      );
      if (detail) line('  ' + detail);
    },
    panel(title, lines) {
      line(interactive ? '\n' + style('bold', title) : title);
      for (const item of lines) line('  ' + item);
    },
    notify(text) {
      line(text);
    },
    // 按行输出时，命令跑得久就每 30 秒报一次还在跑，免得像卡住了。
    working(info) {
      clearInterval(this.workingTimer);
      if (!info) return;
      const started = Date.now();
      this.workingTimer = setInterval(() => {
        const seconds = Math.round((Date.now() - started) / 1000);
        line('  … ' + info.path.split('\n')[0].slice(0, 80) + ' · ' + seconds + 's');
      }, 30000);
      this.workingTimer.unref?.();
    },
    phase(info) {
      line(phaseText(info));
    },
    // 按行输出不能清屏，保留原样。
    clear() {},
    async progress(label, task) {
      if (!interactive) return task();
      const frames = ['◐', '◓', '◑', '◒'];
      let index = 0;
      const tick = () =>
        process.stdout.write(
          '\r\x1b[2K' +
            style('cyan', frames[index++ % frames.length]) +
            ' ' +
            label,
        );
      tick();
      const timer = setInterval(tick, 110);
      try {
        return await task();
      } finally {
        clearInterval(timer);
        process.stdout.write('\r\x1b[2K');
      }
    },
    async suspend(task) {
      return task();
    },
  };
}
