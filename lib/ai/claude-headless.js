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

// 改文件和跑命令的工具，逐项确认时要先问用户。
const writeTools = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit']);
const commandTools = new Set(['Bash', 'BashOutput', 'KillShell']);

// 逐项确认：不交给 Claude Code 自己判断，而是用 stdio 权限协议把每次询问转给 aipart。
// 完整权限：跳过检查。只读步骤：只给读文件的工具。
export function headlessArgs({ model, access, extraDir, prompt, readOnly, textOnly }) {
  const ask = !textOnly && !readOnly && access !== 'full';
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--no-session-persistence',
    ...(ask ? ['--input-format', 'stream-json', '--permission-prompt-tool', 'stdio'] : []),
    ...(textOnly
      ? ['--tools', '', '--strict-mcp-config', '--disable-slash-commands', '--setting-sources', '', '--permission-mode', 'dontAsk']
      : readOnly
      ? ['--tools', 'Read,Glob,Grep', '--permission-mode', 'dontAsk']
      : access === 'full'
        ? ['--dangerously-skip-permissions']
        : ['--permission-mode', 'default']),
    ...(model ? ['--model', model] : []),
    ...(extraDir && !readOnly ? ['--add-dir', extraDir] : []),
    // 逐项确认时任务说明从标准输入发，命令行上不再带。
    ...(ask || textOnly ? [] : ['--', prompt]),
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

// 把 Claude Code 的权限询问转成 aipart 的确认框。回答 'always' 后本次任务不再询问。
async function answerPermission(request, { confirm, permissions, extraDir }) {
  const name = request.tool_name;
  const input = request.input ?? {};
  const target = describe(name, input);
  // 回执文件在 aipart 自己的目录里，写它不用问。
  const ownFile = extraDir && typeof target === 'string' && target.startsWith(extraDir);
  if (permissions.allowAll || ownFile || (!writeTools.has(name) && !commandTools.has(name)))
    return { behavior: 'allow', updatedInput: input };
  const answer = await confirm?.(
    commandTools.has(name)
      ? { type: 'command', command: String(input.command ?? target) }
      : {
          type: 'write',
          path: String(target),
          before: typeof input.old_string === 'string' ? input.old_string : null,
          after: String(input.new_string ?? input.content ?? ''),
        },
  );
  if (answer === 'always') permissions.allowAll = true;
  return answer
    ? { behavior: 'allow', updatedInput: input }
    : { behavior: 'deny', message: t('ai.headless.userDenied') };
}

export function runHeadless(root, options, onEvent) {
  const { confirm, prompt, extraDir, readOnly, access, textOnly } = options;
  const ask = !textOnly && !readOnly && access !== 'full';
  const permissions = { allowAll: false };
  return new Promise((resolve, reject) => {
    const child = spawn('claude', headlessArgs(options), {
      cwd: root,
      env: claudeEnv(),
      stdio: [ask || textOnly ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    const send = (message) => {
      if (child.stdin?.writable) child.stdin.write(JSON.stringify(message) + '\n');
    };
    child.stdin?.on('error', () => {});
    if (textOnly) child.stdin.end(prompt);
    if (ask) {
      send({ type: 'control_request', request_id: 'aipart-init', request: { subtype: 'initialize' } });
      send({ type: 'user', message: { role: 'user', content: prompt } });
    }
    let result = null;
    let stderr = '';
    // 正在跑的工具：tool_use 时开始，对应的 tool_result 回来时结束，界面据此显示计时。
    const running = new Map();
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-4000);
    });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', async (line) => {
      let event;
      try {
        event = JSON.parse(line);
      } catch {
        return;
      }
      if (ask && event.type === 'control_request' && event.request?.subtype === 'can_use_tool') {
        let response;
        try {
          response = await answerPermission(event.request, { confirm, permissions, extraDir });
        } catch (error) {
          // 用户在确认框里按了 ctrl+c：拒绝这一次，然后停止整个任务。
          send({
            type: 'control_response',
            response: {
              subtype: 'success',
              request_id: event.request_id,
              response: { behavior: 'deny', message: t('ai.headless.userDenied'), interrupt: true },
            },
          });
          child.kill();
          reject(error);
          return;
        }
        send({
          type: 'control_response',
          response: { subtype: 'success', request_id: event.request_id, response },
        });
        return;
      }
      if (event.type === 'assistant')
        for (const block of event.message?.content ?? []) {
          if (block?.type === 'tool_use') {
            const path = describe(block.name, block.input);
            running.set(block.id, block.name);
            onEvent?.({ type: 'tool', name: block.name, path });
            onEvent?.({ type: 'running', id: block.id, name: block.name, path });
          }
          if (block?.type === 'text' && block.text?.trim())
            onEvent?.({ type: 'text', text: block.text });
        }
      if (event.type === 'user')
        for (const block of event.message?.content ?? [])
          if (block?.type === 'tool_result' && running.has(block.tool_use_id)) {
            running.delete(block.tool_use_id);
            onEvent?.({ type: 'finished', id: block.tool_use_id });
          }
      if (event.type === 'result') {
        result = event;
        if (ask) child.stdin.end();
      }
    });
    child.on('error', (error) =>
      reject(
        error.code === 'ENOENT'
          ? Error(t('ai.headless.notInstalled'))
          : error,
      ),
    );
    child.on('close', (code) => {
      for (const id of running.keys()) onEvent?.({ type: 'finished', id });
      const denials = Array.isArray(result?.permission_denials)
        ? result.permission_denials
        : [];
      if (result?.is_error || (code !== 0 && !result))
        return reject(failure(String(result?.result ?? stderr).trim()));
      resolve({ denials, text: String(result?.result ?? '') });
    });
  });
}
