// 执行模板档案声明的步骤。只运行这里映射出的固定命令，不经过 shell，不自动换源。

import { spawn } from 'node:child_process';
import { redact } from './redact.mjs';

const TIMEOUT_MS = { install: 15 * 60_000, script: 10 * 60_000 };

/** 步骤 → 实际命令。pnpm 经 corepack 调用，版本跟随工程 packageManager 字段。 */
export function stepCommand(step) {
  if (step.run === 'install') return { command: 'corepack', args: ['pnpm', 'install', '--frozen-lockfile'] };
  return { command: 'corepack', args: ['pnpm', 'run', step.script] };
}

export function describeStep(step) {
  const { command, args } = stepCommand(step);
  return `${command} ${args.join(' ')}`;
}

/**
 * 运行单个步骤。
 * @returns {Promise<{ status: 'succeeded' | 'failed' | 'cancelled', durationMs: number, reason?: string }>}
 */
export function runStep(step, { cwd, signal, onOutput, redactPaths }) {
  const { command, args } = stepCommand(step);
  const started = Date.now();
  const timeoutMs = step.run === 'install' ? TIMEOUT_MS.install : TIMEOUT_MS.script;

  return new Promise((resolvePromise) => {
    if (signal?.aborted) {
      resolvePromise({ status: 'cancelled', durationMs: 0, reason: '已取消' });
      return;
    }
    let output = '';
    let settled = false;
    const child = spawn(command, args, {
      cwd,
      shell: false,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, CI: 'true', FORCE_COLOR: '0', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' },
    });

    const collect = (chunk) => {
      const text = chunk.toString('utf8');
      output = (output + text).slice(-64 * 1024);
      onOutput?.(text);
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);

    const finish = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      resolvePromise({ ...result, durationMs: Date.now() - started });
    };
    const reason = (prefix) => {
      const tail = redact(output, { paths: redactPaths });
      return tail ? `${prefix}\n${tail}` : prefix;
    };

    const timer = setTimeout(() => {
      child.kill('SIGTERM');
      finish({ status: 'failed', reason: reason(`超过 ${Math.round(timeoutMs / 60_000)} 分钟未完成，已终止`) });
    }, timeoutMs);
    const onAbort = () => {
      child.kill('SIGTERM');
      finish({ status: 'cancelled', reason: '已取消' });
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    child.on('error', (error) => {
      const hint = error.code === 'ENOENT' ? '找不到 corepack，请使用 Node.js 22.13 及以上版本' : `无法启动：${error.code ?? error.message}`;
      finish({ status: 'failed', reason: hint });
    });
    child.on('close', (code, sig) => {
      if (code === 0) finish({ status: 'succeeded' });
      else finish({ status: 'failed', reason: reason(sig ? `进程被信号 ${sig} 终止` : `退出码 ${code}`) });
    });
  });
}
