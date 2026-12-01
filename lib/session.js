import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { apply, change, json, read, target } from './files.js';
import { init, manifest, project } from './project.js';
import { rules, saveRule, snapshot } from './rules.js';
import { archiveEdits } from './archive.js';
import { preflight } from './client.js';
import { claudeCredential } from './claude-connection.js';
import { apiTurn, isApiClient } from './api-client.js';
import { anthropicTurn } from './anthropic-client.js';
import { runHeadless } from './claude-headless.js';
import { runToolTask } from './tools.js';
import {
  checkReceiptFiles,
  parseReceipt,
  receiptFormat,
  systemPrompt,
  taskPrompt,
} from './task.js';

export function switchClient(root, name, team) {
  project(root);
  preflight(name);
  const edits = init(root, name, false);
  if (team) {
    const config = edits.find((e) => e.name === manifest);
    config.after = json({ ...JSON.parse(config.after), defaultAI: name });
  }
  edits.push(change(root, '@local/settings.json', json({ ai: name })));
  return edits;
}

export function receiptEdits(root, receipt, { keepDesired = false } = {}) {
  const existing = new Map(rules(root).map((rule) => [rule.id, rule]));
  const edits = receipt.rules.map((rule) => {
    const previous = existing.get(rule.id);
    const next =
      previous && keepDesired
        ? { ...rule, enabled: previous.enabled, stages: previous.stages }
        : previous && rule.enabledMissing
          ? { ...rule, enabled: previous.enabled }
          : rule;
    delete next.enabledMissing;
    return saveRule(root, next, previous);
  });
  if (receipt.archive) edits.push(...archiveEdits(root, receipt.archive));
  return edits;
}

export function taskRoute(ai) {
  if (isApiClient(ai)) return 'api';
  return claudeCredential() ? 'anthropic' : 'claude-cli';
}

export async function runTask(
  root,
  { ai, model, type, description, access, confirm, askUser, onEvent },
) {
  const route = taskRoute(ai);
  preflight(ai, { cli: route === 'claude-cli' });
  const state = snapshot(root);
  const receiptPath = '@local/tasks/' + randomUUID() + '.json';
  const absolute = target(root, receiptPath);
  const prompt = taskPrompt({
    type,
    description,
    rules: state.rules,
    archive: state.archive.state === 'missing' ? null : state.archive,
    docs: state.docs,
    receiptPath: absolute,
    submitMode: route === 'claude-cli' ? 'file' : 'tool',
  });
  if (route !== 'claude-cli') {
    const result = await runToolTask({
      root,
      name: ai,
      model,
      turns: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: prompt },
      ],
      ask: (args) =>
        route === 'anthropic'
          ? anthropicTurn(args.model, args.turns, args.tools)
          : apiTurn(args.name, args.model, args.turns, args.tools),
      access,
      confirm,
      askUser,
      validate: (value) => parseReceipt(root, value),
      onEvent,
    });
    if (!result.receipt) throw Error('AI 没有提交回执，可以重试。');
    const receipt = checkReceiptFiles(root, result.parsed);
    fs.mkdirSync(path.dirname(absolute), { recursive: true, mode: 0o700 });
    fs.writeFileSync(absolute, json(result.receipt), { mode: 0o600 });
    return { receipt, model: result.model };
  }
  fs.mkdirSync(path.dirname(absolute), { recursive: true, mode: 0o700 });
  const headless = (text) =>
    runHeadless(
      root,
      { model, access, extraDir: path.dirname(absolute), prompt: text },
      onEvent,
    );
  const run = await headless(systemPrompt + '\n\n' + prompt);
  for (let attempt = 0; ; attempt++) {
    const raw = read(root, receiptPath);
    if (!raw) {
      const denied = [...new Set(run.denials.map((item) => item.tool_name))];
      throw Error(
        denied.length
          ? 'Claude Code 没有权限使用 ' +
              denied.join('、') +
              '，任务没有完成。可以把 AI 权限改为完整权限后重试。'
          : 'AI 没有写回执，可以运行 aipart sync 重试。',
      );
    }
    let reason;
    try {
      const receipt = parseReceipt(root, JSON.parse(raw));
      checkReceiptFiles(root, receipt);
      return { receipt, model };
    } catch (error) {
      reason = error instanceof SyntaxError ? '不是有效的 JSON' : error.message;
    }
    if (attempt >= 1) throw Error('回执格式不正确：' + reason);
    onEvent?.({ type: 'retry', reason });
    await headless(
      [
        '你刚才写的回执没有通过校验：' + reason + '。',
        '项目里的改动已经完成，不要重做，只修正回执文件：' + absolute,
        receiptFormat,
      ].join('\n\n'),
    );
  }
}

export function saveReceipt(root, receipt, options) {
  const edits = receiptEdits(root, receipt, options);
  apply(root, edits);
  return edits;
}
