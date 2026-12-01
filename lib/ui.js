import { styleText as style } from 'node:util';

export const tty = Boolean(process.stdin.isTTY && process.stdout.isTTY);
const theme = {
  prefix: { idle: style('cyan', '◆'), done: style('green', '✓') },
  style: { highlight: (text) => style('cyan', text) },
  helpMode: 'always',
};

async function prompts() {
  if (!tty) throw Error('请在交互终端操作，或通过命令参数指定选项');
  return import('@inquirer/prompts');
}

export async function menu(message, choices, selected) {
  return (await prompts()).select({
    message,
    choices,
    default: selected,
    theme,
  });
}

export async function searchableMenu(message, choices) {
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
}

export async function multiple(message, choices, { required = true } = {}) {
  return (await prompts()).checkbox({
    message,
    choices,
    theme,
    required,
    instructions: '↑↓ 移动 · 空格勾选 · 回车确认',
  });
}

export async function question(message, { optional = false } = {}) {
  return (await prompts()).input({
    message,
    theme,
    validate: (answer) =>
      optional || Boolean(answer.trim()) || '请输入内容',
  });
}

export async function secret(message) {
  return (await prompts()).password({ message, mask: '*', theme });
}

export async function confirm(message) {
  return (await prompts()).confirm({ message, default: false, theme });
}

export function heading(title, detail) {
  console.log(
    '\n' + style(['bold', 'cyan'], '◆ aipart') + '  ' + style('bold', title),
  );
  if (detail) console.log('  ' + detail);
}

export function panel(title, lines) {
  console.log('\n' + style('bold', title));
  for (const line of lines) console.log('  ' + line);
}

export async function progress(label, task) {
  if (!tty) return task();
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
}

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
