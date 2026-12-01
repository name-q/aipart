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
import { placeholderFiles } from './docs.js';
import {
  checkReceiptFiles,
  mergeResults,
  parsePhase,
  phaseFormat,
  phaseLabel,
  phasePrompt,
  planPhases,
  askNote,
  systemPrompt,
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
          : { ...rule };
    delete next.enabledMissing;
    return saveRule(root, next, previous);
  });
  if (receipt.archive) edits.push(...archiveEdits(root, receipt.archive));
  return edits;
}

export function saveReceipt(root, receipt, options) {
  const edits = receiptEdits(root, receipt, options);
  apply(root, edits);
  return edits;
}

export function taskRoute(ai) {
  if (isApiClient(ai)) return 'api';
  return claudeCredential() ? 'anthropic' : 'claude-cli';
}

const progressFile = '@local/task-progress.json';

function readProgress(root, key) {
  const saved = JSON.parse(read(root, progressFile) ?? 'null');
  return saved?.key === key ? saved : null;
}

function writeProgress(root, value) {
  apply(root, [change(root, progressFile, value ? json(value) : null)]);
}

export function clearProgress(root) {
  if (read(root, progressFile) !== null) writeProgress(root, null);
}

async function runPhase(root, phase, options) {
  const { ai, model, access, confirm, askUser, onEvent, route, prompt } =
    options;
  const validate = (value) => parsePhase(root, phase, value);
  const system =
    systemPrompt +
    '\n' +
    (route !== 'claude-cli' && askUser ? askNote.tool : askNote.none);
  if (route !== 'claude-cli') {
    const result = await runToolTask({
      root,
      name: ai,
      model,
      turns: [
        { role: 'system', content: system },
        { role: 'user', content: prompt },
      ],
      ask: (args) =>
        route === 'anthropic'
          ? anthropicTurn(args.model, args.turns, args.tools)
          : apiTurn(args.name, args.model, args.turns, args.tools),
      access,
      confirm,
      askUser,
      validate,
      onEvent,
    });
    if (!result.receipt) throw Error('AI 没有提交回执，可以重试。');
    return { parsed: result.parsed, model: result.model };
  }
  const file = options.receiptFile;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.rmSync(file, { force: true });
  const headless = (text) =>
    runHeadless(
      root,
      { model, access, extraDir: path.dirname(file), prompt: text },
      onEvent,
    );
  const run = await headless(system + '\n\n' + prompt);
  for (let attempt = 0; ; attempt++) {
    const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (raw === null) {
      const denied = [...new Set(run.denials.map((item) => item.tool_name))];
      throw Error(
        denied.length
          ? 'Claude Code 没有权限使用 ' +
              denied.join('、') +
              '，这一步没有完成。可以把 AI 权限改为完整权限后重试。'
          : 'AI 没有写回执，可以重试。',
      );
    }
    let reason;
    try {
      return { parsed: validate(JSON.parse(raw)), model };
    } catch (error) {
      reason = error instanceof SyntaxError ? '不是有效的 JSON' : error.message;
    }
    if (attempt >= 1) throw Error('回执格式不正确：' + reason);
    onEvent?.({ type: 'retry', reason });
    await headless(
      [
        '你刚才写的回执没有通过校验：' + reason + '。',
        '项目里的改动已经完成，不要重做，只修正回执文件：' + file,
        '回执格式：\n' + phaseFormat(phase),
      ].join('\n\n'),
    );
  }
}

export async function runTask(
  root,
  {
    ai,
    model,
    type,
    description,
    access,
    confirm,
    askUser,
    onEvent,
    review,
  },
) {
  const route = taskRoute(ai);
  preflight(ai, { cli: route === 'claude-cli' });
  const start = snapshot(root);
  const phases = planPhases(type, {
    archiveState: start.archive.state,
    placeholders: placeholderFiles(root).length > 0,
    rules: start.rules,
    target: type === 'land' ? description : undefined,
  });
  const key = JSON.stringify([type, description ?? '', phases.map((p) => p.key)]);
  const progress = readProgress(root, key) ?? { key, done: [] };
  const results = [];
  const followUp = [];
  let current = model;
  for (const [index, phase] of phases.entries()) {
    if (progress.done.includes(phase.key)) {
      onEvent?.({
        type: 'phase',
        label: phaseLabel(phase),
        index,
        total: phases.length,
        skipped: true,
      });
      continue;
    }
    onEvent?.({
      type: 'phase',
      label: phaseLabel(phase),
      index,
      total: phases.length,
    });
    const state = snapshot(root);
    if (phase.kind === 'land')
      phase.rule =
        state.rules.find((rule) => rule.id === phase.rule.id) ?? phase.rule;
    const prompt = phasePrompt({
      phase,
      index,
      total: phases.length,
      description: type === 'land' ? '' : description,
      archive: state.archive.state === 'missing' ? null : state.archive,
      rules: state.rules,
      docs: state.docs,
      receiptPath: target(root, '@local/tasks/' + randomUUID() + '.json'),
      submitMode: route === 'claude-cli' ? 'file' : 'tool',
    });
    const receiptFile = prompt.match(/完成后把回执写入：(.+)$/m)?.[1]?.trim();
    const { parsed, model: used } = await runPhase(root, phase, {
      ai,
      model: current,
      access,
      confirm,
      askUser,
      onEvent,
      route,
      prompt,
      receiptFile,
    });
    current = used ?? current;
    checkReceiptFiles(root, parsed);
    if (review && !(await review(phase, parsed)))
      return { cancelled: true, model: current, results };
    saveReceipt(root, parsed, { keepDesired: phase.kind === 'land' });
    results.push(parsed);
    if (parsed.followUp) followUp.push(...parsed.followUp);
    progress.done.push(phase.key);
    writeProgress(root, progress);
  }
  clearProgress(root);
  return {
    receipt: mergeResults(results),
    model: current,
    phases,
    followUp,
  };
}
