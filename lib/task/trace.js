// 规则落地轨迹录制器：在任务执行期间同步记录用户对话、AI 工具调用、裁决与文件 Diff。
// 仅写入本机个人目录（~/.aipart/projects/<hash>/traces/），绝不污染项目 Git 工作区。
import fs from 'node:fs';
import path from 'node:path';
import { localRoot } from '../project/storage.js';

const MAX_SNIPPET = 4000;
const MAX_DIFF_LINES = 160;
const MAX_EVENTS = 240;

const SECRET_PATTERNS = [
  /sk-[A-Za-z0-9_-]{16,}/g,
  /glpat-[A-Za-z0-9_-]{16,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  /(api[_-]?key|token|secret|password)\s*[:=]\s*["']?[^\s"',;]{10,}/gi,
];

export function redactText(input) {
  let out = String(input ?? '');
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, '[REDACTED]');
  }
  return out;
}

export function buildLineDiff(relPath, before, after) {
  const prevLines = (before ?? '').split('\n');
  const nextLines = (after ?? '').split('\n');
  const out = [`--- a/${relPath}`, `+++ b/${relPath}`];
  const maxLen = Math.max(prevLines.length, nextLines.length);
  let emitted = 0;
  for (let i = 0; i < maxLen && emitted < MAX_DIFF_LINES; i++) {
    const p = prevLines[i];
    const n = nextLines[i];
    if (p === n) {
      if (i < 2 || (i > 0 && prevLines[i - 1] !== nextLines[i - 1])) {
        out.push(` ${p ?? ''}`);
        emitted++;
      }
      continue;
    }
    if (p !== undefined) {
      out.push(`-${p}`);
      emitted++;
    }
    if (n !== undefined && emitted < MAX_DIFF_LINES) {
      out.push(`+${n}`);
      emitted++;
    }
  }
  if (maxLen > MAX_DIFF_LINES) out.push('... (diff truncated)');
  return redactText(out.join('\n')).slice(0, MAX_SNIPPET);
}

export function tracesDir(root) {
  return path.join(localRoot(root), 'traces');
}

function safeId(id) {
  return String(id ?? 'latest').replace(/[^\w.-]/g, '_').slice(0, 80) || 'latest';
}

export function createTraceRecorder(root, { type, description, ai, model } = {}) {
  const startedAt = new Date().toISOString();
  const events = [];
  const diffs = [];
  const touchedFiles = new Set();

  const push = (entry) => {
    if (events.length >= MAX_EVENTS) return;
    events.push({ at: new Date().toISOString(), ...entry });
  };

  if (description) {
    push({ role: 'user', kind: 'prompt', text: redactText(description).slice(0, 2000) });
  }

  return {
    recordAsk({ question, options, answer }) {
      push({
        role: 'qa',
        kind: 'ask_user',
        question: redactText(question).slice(0, 600),
        options: Array.isArray(options)
          ? options.map((o) => (typeof o === 'string' ? o : o?.label)).filter(Boolean)
          : [],
        answer: redactText(answer).slice(0, 1000),
      });
    },
    recordDecision({ match, proposal, verdict }) {
      push({
        role: 'decision',
        kind: 'decide',
        matchType: match?.type ?? 'new',
        proposalTitle: redactText(proposal?.title ?? '').slice(0, 200),
        mode: verdict?.mode ?? 'cancel',
        stages: verdict?.stages ?? null,
      });
    },
    recordEvent(event) {
      if (!event) return;
      if (event.type === 'tool') {
        push({
          role: 'ai-op',
          kind: event.name,
          path: event.path ?? '',
          query: event.query ? redactText(event.query).slice(0, 200) : undefined,
        });
      } else if (event.type === 'write') {
        if (event.path) touchedFiles.add(event.path);
        push({ role: 'ai-op', kind: 'write_file', path: event.path ?? '' });
        if (event.diff) {
          diffs.push({
            path: event.path ?? 'unknown',
            diff: redactText(event.diff).slice(0, MAX_SNIPPET),
          });
        }
      } else if (event.type === 'command') {
        push({
          role: 'ai-op',
          kind: 'run_command',
          command: redactText(event.command ?? '').slice(0, 400),
        });
      }
    },
    save({ ruleIds = [], summary = '' } = {}) {
      const dir = tracesDir(root);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const payload = {
        schema: 'aipart-trace/v1',
        type: type ?? 'task',
        ai: ai ?? '',
        model: model ?? '',
        startedAt,
        finishedAt: new Date().toISOString(),
        summary: redactText(summary).slice(0, 2000),
        ruleIds: ruleIds.filter(Boolean),
        files: [...touchedFiles],
        conversation: events,
        diffs: diffs.slice(0, 30),
      };
      const latestFile = path.join(dir, 'latest.json');
      fs.writeFileSync(latestFile, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
      for (const id of ruleIds) {
        if (!id) continue;
        fs.writeFileSync(
          path.join(dir, safeId(id) + '.json'),
          JSON.stringify(payload, null, 2) + '\n',
          { mode: 0o600 },
        );
      }
      return payload;
    },
  };
}

export function readRuleTrace(root, ruleId) {
  const dir = tracesDir(root);
  const candidates = [ruleId ? path.join(dir, safeId(ruleId) + '.json') : null, path.join(dir, 'latest.json')].filter(Boolean);
  for (const file of candidates) {
    if (!fs.existsSync(file)) continue;
    try {
      return JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {
      // 忽略损坏的旧轨迹文件
    }
  }
  return null;
}
