// 试建报告：记录模板版本、归档摘要、工具链、生成参数、各步骤结果、首路由体积与失败原因。
// 报告保存在归档之外，并关联相同的模板版本与摘要。

import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

export const REPORT_SCHEMA = 'aipart.trial-report/v1';

async function version(command, args) {
  try {
    const { stdout } = await run(command, args, { timeout: 30_000, env: { ...process.env, COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' } });
    return stdout.trim();
  } catch {
    return null;
  }
}

/** 读取生成工程中的体积报告（仅当执行了体积统计）。 */
async function bundleSize(projectPath) {
  if (!projectPath) return null;
  try {
    const report = JSON.parse(await readFile(join(projectPath, 'reports', 'bundle-report.json'), 'utf8'));
    return { firstRouteGzipKiB: report.first_route_gzip_kib, budgetKiB: report.budget_kib, withinBudget: report.within_budget };
  } catch {
    return null;
  }
}

/**
 * @param {object} result generate() 的返回值
 * @param {{ label?: string, startedAt: string }} meta
 */
export async function buildReport(result, meta) {
  const pnpm = result.mode === 'verify' && result.path ? await version('corepack', ['pnpm', '--version']) : null;
  return {
    schema: REPORT_SCHEMA,
    label: meta.label ?? null,
    startedAt: meta.startedAt,
    finishedAt: new Date().toISOString(),
    template: {
      id: result.template.id,
      name: result.template.name,
      version: result.template.version,
      archiveSha256: result.template.archiveSha256,
      contentSha256: result.template.contentSha256,
    },
    toolchain: {
      required: result.template.toolchain,
      node: process.version,
      pnpm,
      platform: `${process.platform}-${process.arch}`,
    },
    params: result.params,
    mode: result.mode,
    delivered: result.ok,
    steps: result.steps.map(({ id, label, status, durationMs, reason, detail }) => ({ id, label, status, durationMs, detail, reason })),
    bundle: await bundleSize(result.path),
    failure: result.failure,
    cleanup: result.cleanup,
  };
}
