import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { claudeEnv } from './claude-connection.js';
import { t } from '../i18n/index.js';

const describe = (name, input = {}) =>
  input.file_path ??
  input.path ??
  input.pattern ??
  input.command ??
  input.url ??
  '';

export function headlessArgs({ model, access, extraDir, prompt, readOnly }) {
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--no-session-persistence',
    ...(readOnly
      ? ['--tools', 'Read,Glob,Grep', '--permission-mode', 'dontAsk']
      : access === 'full'
        ? ['--dangerously-skip-permissions']
        : ['--permission-mode', 'acceptEdits']),
    ...(model ? ['--model', model] : []),
    ...(extraDir && !readOnly ? ['--add-dir', extraDir] : []),
    '--',
    prompt,
  ];
}

function failure(text) {
  if (/\b401\b|invalid (?:x-)?api[ -]?key|invalid authentication/i.test(text))
    return Object.assign(
      Error(t('ai.headless.credentialRejected')),
      { code: 'AUTH_INVALID' },
    );
  if (/log\s?in|not logged|authenticat|unauthorized/i.test(text))
    return Error(t('ai.headless.notSignedIn'));
  if (/model_not_found|unknown model|model is not supported/i.test(text))
    return Object.assign(Error(t('ai.headless.modelUnavailable')), {
      code: 'MODEL_UNAVAILABLE',
    });
  if (/rate limit|quota|\b429\b/i.test(text))
    return Error(t('ai.headless.rateLimited'));
  return Error(
    text
      ? t('ai.headless.failedWith', { detail: text.slice(0, 300) })
      : t('ai.headless.failed'),
  );
}

export function runHeadless(root, options, onEvent) {
  return new Promise((resolve, reject) => {
    const child = spawn('claude', headlessArgs(options), {
      cwd: root,
      env: claudeEnv(),
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let result = null;
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (event.type === 'assistant')
        for (const block of event.message?.content ?? []) {
          if (block?.type === 'tool_use')
            onEvent?.({
              type: 'tool',
              name: block.name,
              path: describe(block.name, block.input),
            });
          if (block?.type === 'text' && block.text?.trim())
            onEvent?.({ type: 'text', text: block.text });
        }
      if (event.type === 'result') result = event;
    });
    child.on('error', (error) =>
      reject(
        error.code === 'ENOENT'
          ? Error(t('ai.headless.notInstalled'))
          : error,
      ),
    );
    child.on('close', (code) => {
      const denials = Array.isArray(result?.permission_denials)
        ? result.permission_denials
        : [];
      if (result?.is_error || (code !== 0 && !result))
        return reject(failure(String(result?.result ?? stderr).trim()));
      resolve({ denials, text: String(result?.result ?? '') });
    });
  });
}
