import { execFile, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { apiModels, isApiClient } from './api-client.js';
import { claudeEnv, configuredClaudeModels } from './claude-connection.js';
import { t } from '../i18n/index.js';

const run = promisify(execFile);
export const agents = ['openai', 'claude', 'deepseek'];

export function preflight(name, { cli = false } = {}) {
  if (!agents.includes(name)) throw Error(t('ai.client.chooseAgent', { agents: agents.join(' / ') }));
  if (isApiClient(name) || !cli) return;
  const result = spawnSync(name, ['--version'], {
    encoding: 'utf8',
    timeout: 5000,
  });
  if (result.error || result.status !== 0)
    throw Error(t('ai.client.cannotStart', { name }));
}

async function claudeModels(root) {
  const configured = await configuredClaudeModels();
  if (configured !== null) return configured;
  const child = run(
    'claude',
    [
      '--print',
      '--input-format',
      'stream-json',
      '--output-format',
      'stream-json',
      '--verbose',
      '--restricted',
      '--strict-mcp-config',
      '--no-session-persistence',
    ],
    {
      cwd: root,
      env: claudeEnv(),
      encoding: 'utf8',
      timeout: 8000,
      maxBuffer: 4 * 1024 * 1024,
    },
  );
  child.child.stdin.on('error', () => {});
  child.child.stdin.end(
    JSON.stringify({
      type: 'control_request',
      request_id: 'aipart-models',
      request: { subtype: 'initialize' },
    }) + '\n',
  );
  try {
    const { stdout } = await child;
    const reply = records(stdout).find(
      (event) =>
        event.type === 'control_response' &&
        event.response?.request_id === 'aipart-models' &&
        event.response.subtype === 'success',
    );
    const list = reply?.response.response?.models;
    if (!Array.isArray(list)) return [];
    return list.map((m) => ({
      id: m?.value,
      label: m?.displayName,
      description: m?.description,
    }));
  } catch {
    return [];
  }
}

function records(output) {
  return output
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line));
}

export async function modelCatalog(root, name) {
  if (!agents.includes(name)) return [];
  const models = isApiClient(name)
    ? await apiModels(name)
    : await claudeModels(root);
  const clean = (text, max) =>
    typeof text === 'string'
      ? text
          .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ')
          .trim()
          .slice(0, max)
      : '';
  return [
    ...new Map(
      models
        .filter(
          (m) =>
            typeof m.id === 'string' &&
            /^[a-z0-9~][a-z0-9~/_:.@[\]-]{0,159}$/i.test(m.id),
        )
        .map((m) => [
          m.id,
          {
            ...m,
            label: clean(m.label, 80) || m.id,
            description: clean(m.description, 150),
          },
        ]),
    ).values(),
  ];
}

export function signIn(root, name) {
  preflight(name, { cli: true });
  if (isApiClient(name)) throw Error(t('ai.client.usesApiKey'));
  const result = spawnSync(name, ['auth', 'login'], {
    cwd: root,
    stdio: 'inherit',
  });
  if (result.error || result.status !== 0)
    throw Error(t('ai.client.signInInterrupted'));
}
