// 菜单里反复用到的小工具：选项、取消判断和级别调整。
import { isApiClient, apiKeyName } from '../ai/api-client.js';
import { agents } from '../ai/client.js';
import { stageNames } from '../project/rules.js';
import { menu } from '../ui/index.js';
import { levelLabels, stagesLabels, toolNames } from './format.js';

export const choice = (value, name, description) => ({ value, name, description });
export const cancel = () =>
  Object.assign(Error('已取消'), { name: 'ExitPromptError' });
export const stopped = (error) =>
  error.name === 'ExitPromptError' || error.name === 'AbortPromptError';
export const authError = (error) =>
  ['AUTH_INVALID', 'AUTH_REQUIRED', 'KEY_MISSING'].includes(error.code);

export function chooseAgent(selected) {
  return menu(
    '选择你使用的工具',
    agents.map((name) =>
      choice(
        name,
        toolNames[name],
        isApiClient(name)
          ? name === 'openai'
            ? '使用 ChatGPT 登录或 OpenAI API Key'
            : '使用 ' + apiKeyName(name) + ' 直接访问服务'
          : '支持官方 Key、第三方地址或本机 Claude Code 设置',
      ),
    ),
    selected,
  );
}

export async function adjustStages(rule) {
  const stages = { ...rule.stages };
  for (const stage of stageNames) {
    const current = stages[stage] || 'off';
    const picked = await menu(
      stagesLabels[stage] +
        '（当前' +
        levelLabels[stages[stage] ?? false] +
        (rule.notes?.[stage] ? '，' + rule.notes[stage] : '') +
        '）',
      [
        choice('warn', '提醒'),
        choice('error', '阻断'),
        choice('off', '不拦截'),
      ],
      current,
    );
    if (picked === 'off') delete stages[stage];
    else stages[stage] = picked;
  }
  return stages;
}
