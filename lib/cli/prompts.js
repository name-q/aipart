// 菜单里反复用到的小工具：选项、取消判断和级别调整。
import { isApiClient, apiKeyName } from '../ai/api-client.js';
import { agents } from '../ai/client.js';
import { stageNames } from '../project/rules.js';
import { menu } from '../ui/index.js';
import { levelLabels, stagesLabels, toolNames } from './format.js';
import { t } from '../i18n/index.js';

export const choice = (value, name, description) => ({ value, name, description });
export const cancel = () =>
  Object.assign(Error(t('cli.common.cancelled')), { name: 'ExitPromptError' });
export const stopped = (error) =>
  error.name === 'ExitPromptError' || error.name === 'AbortPromptError';
// esc 只是返回上一层；ctrl+c 才是退出整个程序。
export const backed = (error) => error.name === 'AbortPromptError';
export const authError = (error) =>
  ['AUTH_INVALID', 'AUTH_REQUIRED', 'KEY_MISSING'].includes(error.code);

export function chooseAgent(selected) {
  return menu(
    t('cli.agent.choose'),
    agents.map((name) =>
      choice(
        name,
        toolNames[name],
        isApiClient(name)
          ? name === 'openai'
            ? t('cli.agent.openai')
            : t('cli.agent.apiKey', { key: apiKeyName(name) })
          : t('cli.agent.claude'),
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
      t('cli.stages.adjust', {
        stage: stagesLabels[stage],
        level: levelLabels[stages[stage] ?? false],
        note: rule.notes?.[stage] ? t('cli.stages.adjustNote', { note: rule.notes[stage] }) : '',
      }),
      [
        choice('warn', levelLabels.warn),
        choice('error', levelLabels.error),
        choice('off', levelLabels.none),
      ],
      current,
    );
    if (picked === 'off') delete stages[stage];
    else stages[stage] = picked;
  }
  return stages;
}
