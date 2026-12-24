import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { apiTurn } from '../ai/api-client.js';
import { anthropicTurn } from '../ai/anthropic-client.js';
import { runHeadless } from '../ai/claude-headless.js';
import { preflight } from '../ai/client.js';
import { t, translator } from '../i18n/index.js';
import { localRemotes, parseRemote, sanitized } from '../platform/remote.js';
import { projectLanguage } from '../project/project.js';
import { taskRoute } from './session.js';
import { runToolTask, workspaceFile } from './tools.js';

function git(root, ...args) {
  try {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return null;
  }
}

export function inspectWorkspace(root, run) {
  const expected = sanitized(parseRemote(run.repo_url));
  const remotes = localRemotes(root).map(sanitized);
  const branch = git(root, 'branch', '--show-current');
  const head = git(root, 'rev-parse', '--verify', 'HEAD');
  const missing = [...new Set(run.findings.map((f) => f.path).filter((name) => !workspaceFile(root, name)))];
  return {
    expected, remotes, branch, head, missing,
    matched: Boolean(expected && remotes.includes(expected) && branch && branch === run.branch && git(root, 'rev-parse', '--show-prefix') === ''),
    changed: !head || !run.commit_sha || head !== run.commit_sha,
  };
}

// 本机 Claude Code 不直接拿文件权限，和 API 模型一样把工具调用交给执行器。
async function claudeTurn(root, { model, turns, tools }, tr) {
  const prompt = tr('task.repair.textOnly') + '\n' + JSON.stringify({ tools, turns });
  const { text } = await runHeadless(root, { model, prompt, textOnly: true });
  const call = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/g, ''));
  if (!call?.name || !call.args) throw Error(t('task.session.badToolArgs'));
  return { model, calls: [{ id: randomUUID(), name: call.name, args: call.args }] };
}

export async function runRepair(root, { ai, model, description: run, type, access, confirm, onEvent }) {
  const check = type === 'repair-check';
  const lang = projectLanguage(root);
  const tr = translator(lang);
  const route = taskRoute(ai);
  preflight(ai, { cli: route === 'claude-cli' });
  const files = new Set();
  const read = new Set();
  const pending = new Map();
  let searched = false;
  const findings = run.findings.map(({ rule_id, rule_title, path, line, evidence, reason, suggestion }) => ({
    rule_id, rule_title, path, line, evidence, reason, suggestion,
  }));
  const targets = new Set(findings.map((f) => workspaceFile(root, f.path)).filter(Boolean));
  const system = [tr('task.repair.boundary'), tr(check ? 'task.repair.check' : 'task.repair.fix'), tr('task.repair.report')];
  const result = await runToolTask({
    root, name: ai, model, lang, access, confirm, workspaceOnly: true,
    turns: [
      { role: 'system', content: system.join('\n') },
      { role: 'user', content: JSON.stringify({ findings }) },
    ],
    ask: (args) => {
      if (route === 'claude-cli') return claudeTurn(root, args, tr);
      if (route === 'anthropic') return anthropicTurn(args.model, args.turns, args.tools);
      return apiTurn(ai, args.model, args.turns, args.tools);
    },
    onEvent(event) {
      if (event.type === 'writePending') pending.set(event.path, 'task.repair.notWritten');
      if (event.type === 'writeRefused') pending.set(event.path, 'task.repair.refused');
      if (event.type === 'write' || event.type === 'writeUnchanged') pending.delete(event.path);
      if (event.type === 'write') files.add(event.path);
      if (event.type === 'tool' && event.name === 'read_file') read.add(event.path);
      if (event.type === 'tool' && event.name === 'search' && event.path === '.') searched = true;
      onEvent?.(event);
    },
    validate({ summary, unfinished }) {
      if (typeof summary !== 'string' || !summary.trim() || !Array.isArray(unfinished) || unfinished.some((s) => typeof s !== 'string'))
        throw Error(tr('task.repair.report'));
      if (!unfinished.length && !pending.size) {
        if (check && !searched) throw Error(tr('task.repair.check'));
        if (!check && (!read.size || [...targets].some((path) => !read.has(path))))
          throw Error(tr('task.repair.verify'));
      }
      const failed = [...pending].map(([path, key]) => tr(key, { path }));
      return { summary, unfinished: [...unfinished, ...failed], files: [...files], rules: [] };
    },
  });
  if (!result.parsed) throw Error(t('task.session.noSubmit'));
  return { model: result.model, receipt: result.parsed };
}
