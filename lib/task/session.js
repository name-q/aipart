import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { apply, change, json, read, target } from '../project/files.js';
import { init, manifest, project, projectLanguage } from '../project/project.js';
import { normalizeRule, rules, saveRule, snapshot } from '../project/rules.js';
import {
  archiveEdits,
  baseDiff,
  baseFiles,
  fingerprint as fingerprintOf,
  readArchive,
  refreshEdits,
} from '../project/archive.js';
import { clearReviewEdits, reviewEdits } from '../project/review-state.js';
import { preflight } from '../ai/client.js';
import { claudeGateway } from '../ai/claude-connection.js';
import { apiTurn, isApiClient } from '../ai/api-client.js';
import { anthropicTurn } from '../ai/anthropic-client.js';
import { runHeadless } from '../ai/claude-headless.js';
import { runToolTask } from './tools.js';
import { placeholderFiles } from '../project/docs.js';
import {
  checkReceiptFiles,
  mergeResults,
  parsePhase,
  phaseFormat,
  phaseLabel,
  ruleDetail,
  phasePrompt,
  planPhases,
  askNote,
  readOnlyPhases,
  receiptLine,
  systemPrompt,
} from './task.js';
import { t, translator } from '../i18n/index.js';
import { createTraceRecorder } from './trace.js';
import { packageEdit, packages } from '../project/packages.js';
import { installed, linkEdit, linksFor, validVersion } from '../platform/rule-versions.js';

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

export function receiptEdits(root, receipt, { keepDesired = false, source, revision } = {}) {
  const existing = new Map(rules(root).map((rule) => [rule.id, rule]));
  if (source && existing.has(source.ruleId) && source.target?.id !== source.ruleId) throw Error(t('project.rule.changed'));
  if (source?.target && JSON.stringify(existing.get(source.target.id)) !== JSON.stringify(source.target))
    throw Error(t('project.rule.changed'));
  const nextRules = [];
  const edits = receipt.rules.map((rule) => {
    const previous = existing.get(rule.id);
    const next =
      previous && keepDesired
        ? { ...rule, enabled: previous.enabled, stages: previous.stages }
        : previous && rule.enabledMissing
          ? { ...rule, enabled: previous.enabled }
          : { ...rule };
    delete next.enabledMissing;
    // 来源由本机确定，不接受模型回传的关联 ID。合并到已有规则时保留原 ID。
    delete next.sourceIds;
    const ids = new Set(previous?.sourceIds);
    if (source) {
      ids.add(source.packId);
      ids.add(source.ruleId);
    }
    ids.delete(rule.id);
    if (ids.size) next.sourceIds = [...ids];
    const selected = revision?.target ?? source?.target;
    nextRules.push(next);
    return saveRule(root, next, selected?.id === rule.id ? selected : previous);
  });
  const remote = revision?.remote ?? source;
  const [rule] = receipt.rules;
  const addLink = (instance, id, link) => {
    const edit = linkEdit(root, instance, id, link);
    const prior = edits.find((item) => item.name === edit.name);
    if (prior) prior.after = json([...JSON.parse(prior.after).filter((item) => item.id !== link.id), link]);
    else edits.push(edit);
  };
  if (remote?.instance && validVersion(remote.pack?.version) && rule?.status === 'landed' && !receipt.unfinished?.length) {
    const { instance, pack, dirty, link } = remote;
    const current = linksFor(root, instance, rule.id).find((item) => item.id === pack.id);
    if (JSON.stringify(current) !== JSON.stringify(link)) throw Error(t('cli.versions.stale'));
    addLink(instance, rule.id, installed(rule, pack, dirty));
  }
  const records = packages(root);
  for (const next of nextRules) {
    const related = records.filter((entry) => entry.localRuleId === next.id && entry.status !== 'landed');
    const current = remote?.pack;
    if (current) {
      const index = related.findIndex((entry) => entry.id === current.id && entry.instance === remote.instance);
      if (index >= 0) related.splice(index, 1);
      edits.push(packageEdit(root, current, { instance: remote.instance, localRuleId: next.id,
        status: next.status, error: next.error }));
    }
    for (const entry of related) {
      const pack = { id: entry.id, kind: entry.kind, name: entry.name, version: entry.requestedVersion,
        trace: { rule_id: entry.sourceRuleId } };
      edits.push(packageEdit(root, pack, { instance: entry.instance, localRuleId: next.id,
        status: next.status, error: next.error }));
      if (next.status === 'landed' && !receipt.unfinished?.length && entry.instance && validVersion(pack.version))
        addLink(entry.instance, next.id, installed(next, pack));
    }
  }
  // 新档案替换旧档案，之前对旧档案的复核结论一起作废。
  if (receipt.archive) edits.push(...archiveEdits(root, receipt.archive), ...clearReviewEdits(root));
  return edits;
}

export function saveReceipt(root, receipt, options) {
  const edits = receiptEdits(root, receipt, options);
  apply(root, edits);
  return edits;
}

export function taskRoute(ai) {
  if (isApiClient(ai)) return 'api';
  return claudeGateway() ? 'anthropic' : 'claude-cli';
}

const progressFile = '@local/task-progress.json';

function removeStepFiles(files) {
  for (const file of files) fs.rmSync(file, { force: true });
  try {
    fs.rmdirSync(path.dirname(files[0]));
  } catch {
    // 目录里还有别的任务的文件，或者已经不在了。
  }
}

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
  const { ai, model, access, confirm, askUser, onEvent, route, prompt, lang, rules: current = [] } =
    options;
  // 交给 AI 的文字用项目语言，抛给用户的错误用界面语言。
  const tr = translator(lang);
  // 档案里的基础文件在回执校验时就用代码验一遍：不存在、是目录或被项目忽略的路径退回给 AI，
  // 让它换成具体的文件，而不是保存时悄悄丢掉。
  const validate = (value) => {
    const parsed = parsePhase(root, phase, value, lang, { rules: current });
    if (phase.kind === 'plan' && options.source?.target)
      parsed.match = { type: 'update', id: options.source.target.id, no: options.source.target.no };
    if (phase.kind === 'plan' && options.revision) {
      const { target, remote } = options.revision;
      if (remote) parsed.match = { type: 'update', id: target.id, no: target.no };
      else if (parsed.match.type !== 'new' && (parsed.match.id !== target.id || parsed.match.type === 'conflict'))
        throw Error(tr('task.prompt.modify'));
    }
    if (phase.kind === 'analyze' && parsed.archive) {
      const listed = [
        ...new Set([...parsed.archive.files, ...parsed.archive.checks.flatMap((check) => check.files)]),
      ];
      const { kept, dropped } = baseFiles(root, listed);
      if (dropped.length)
        throw Error(
          tr('task.errors.badBaseFiles', {
            items: dropped.map((item) =>
              tr('task.errors.baseItem', { path: item.path, reason: tr('task.errors.baseReason.' + item.reason) }),
            ),
          }),
        );
      if (!kept.length) throw Error(tr('task.errors.noBaseFiles'));
    }
    return parsed;
  };
  const details = phase.kind === 'plan' && current.length ? current.map(ruleDetail) : undefined;
  const note = askNote(lang);
  const system =
    systemPrompt(lang) +
    '\n' +
    (route !== 'claude-cli' && askUser ? note.tool : note.none);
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
      readOnly: readOnlyPhases.has(phase.kind),
      onEvent,
      lang,
      ruleDetails: details,
    });
    if (!result.receipt) throw Error(t('task.session.noSubmit'));
    return { parsed: result.parsed, model: result.model };
  }
  const file = options.receiptFile;
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  fs.rmSync(file, { force: true });
  // 本机 Claude Code 用不了 get_rule，规则详情写成文件放在回执旁边，任务说明里给出路径。
  if (details && options.rulesFile)
    fs.writeFileSync(options.rulesFile, JSON.stringify(details, null, 2), { mode: 0o600 });
  const headless = (text) =>
    runHeadless(
      root,
      {
        model,
        access,
        confirm,
        extraDir: path.dirname(file),
        prompt: text,
        readOnly: readOnlyPhases.has(phase.kind),
      },
      onEvent,
    );
  const readOnly = readOnlyPhases.has(phase.kind);
  const text = readOnly
    ? prompt.replace(receiptLine(lang), () => tr('task.retry.readOnly'))
    : prompt;
  let run = await headless(system + '\n\n' + text);
  for (let attempt = 0; ; attempt++) {
    if (readOnly) {
      const reply = String(run.text ?? '').trim();
      const body = reply.match(/\{[\s\S]*\}/)?.[0];
      if (body) fs.writeFileSync(file, body, { mode: 0o600 });
    }
    const raw = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null;
    if (raw === null) {
      const denied = [...new Set(run.denials.map((item) => item.tool_name))];
      throw Error(
        denied.length
          ? t('task.session.denied', { tools: denied })
          : t('task.session.noReceipt'),
      );
    }
    let reason;
    try {
      return { parsed: validate(JSON.parse(raw)), model };
    } catch (error) {
      reason =
        error instanceof SyntaxError ? tr('task.errors.invalidJson') : error.message;
    }
    if (attempt >= 1) throw Error(t('task.session.badReceipt', { reason }));
    onEvent?.({ type: 'retry', reason });
    run = await headless(
      [
        tr('task.retry.rejected', { reason }),
        readOnly
          ? tr('task.retry.previous', { raw })
          : tr('task.retry.fixFile', { file }),
        tr('task.retry.format', { format: phaseFormat(phase, lang) }),
      ].join('\n\n'),
    );
  }
}

// 非交互时按关系自动处理：重复的不改动，同一件事就修改原规则，冲突的留给人决定。
export function autoVerdict(match, proposal) {
  if (match.type === 'same') return { redirect: 'same' };
  if (match.type === 'conflict') return { redirect: 'conflict' };
  return { mode: match.type === 'update' ? 'update' : 'new', stages: proposal.stages };
}

// 按用户的选择得出要落实的规则。修改原规则时沿用它的编号、序号和落地记录，AI 在原配置上改。
function plannedRule({ mode, stages }, proposal, existing, source) {
  if (!existing || mode === 'new' || mode === 'replace') {
    const { id: _id, no: _no, ...rest } = proposal;
    return { ...rest, id: source?.ruleId ?? randomUUID(), stages };
  }
  // 用户重新提出了这条约定，原规则停用着也一并启用。
  if (mode === 'exception')
    return {
      ...existing,
      enabled: true,
      stages,
      exceptions: [existing.exceptions, proposal.exceptions || proposal.content].filter(Boolean).join('；'),
      decisions: [existing.decisions, proposal.decisions].filter(Boolean).join('；'),
      status: 'pending',
    };
  return {
    ...existing,
    enabled: true,
    title: proposal.title || existing.title,
    content: proposal.content || existing.content,
    exceptions: proposal.exceptions ?? existing.exceptions,
    decisions: proposal.decisions ?? existing.decisions,
    scope: proposal.scope || existing.scope,
    notes: proposal.notes ?? existing.notes,
    stages,
    status: 'pending',
  };
}

export async function runTask(
  root,
  {
    ai,
    model,
    type,
    description,
    source,
    revision,
    publishing,
    action,
    access,
    confirm,
    askUser,
    onEvent,
    decide,
  },
) {
  const route = taskRoute(ai);
  preflight(ai, { cli: route === 'claude-cli' });
  const start = snapshot(root);
  const lang = projectLanguage(root);
  const phases = planPhases(type, {
    archiveState: start.archive.state,
    placeholders: placeholderFiles(root).length > 0,
    rules: start.rules,
    target: type === 'land' ? description : undefined,
  });
  // 界面上的步骤名按这次的改动命名（启用、停用、调整），不影响任务说明和进度记录。
  if (type === 'land' && action)
    for (const phase of phases) if (phase.kind === 'land') phase.action = action;
  const key = JSON.stringify([type, description ?? '', phases.map((p) => p.key),
    ...(source ? [source.ruleId, source.packId, source.instance, source.pack?.version] : []),
    ...(revision ? [revision.target, revision.remote?.link, revision.remote?.pack.version] : []),
    ...(publishing ? [publishing] : [])]);
  const progress = readProgress(root, key) ?? { key, done: [] };
  if (source && progress.sourceTarget) source = { ...source, target: progress.sourceTarget };
  const results = [];
  let incomplete = false;
  const recorder = createTraceRecorder(root, { type, description, ai, model });
  const tracedEvent = (event) => {
    recorder.recordEvent(event);
    onEvent?.(event);
  };
  const tracedAsk = askUser
    ? async (payload) => {
        const answer = await askUser(payload);
        recorder.recordAsk({ ...payload, answer });
        return answer;
      }
    : undefined;
  let current = model;
  let planned = progress.planned ?? null;
  for (const [index, phase] of phases.entries()) {
    if (phase.fromPlan) phase.rule = planned ?? { title: t('task.session.newRule') };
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
    if (source?.target && JSON.stringify(state.rules.find((item) => item.id === source.target.id)) !== JSON.stringify(source.target))
      throw Error(t('project.rule.changed'));
    if (revision && JSON.stringify(state.rules.find((item) => item.id === revision.target.id)) !== JSON.stringify(revision.target))
      throw Error(t('project.rule.changed'));
    if (phase.kind === 'review') {
      phase.changed = state.archive.changed;
      phase.diff = baseDiff(root, readArchive(root), phase.changed);
    }
    if (phase.fromPlan) {
      if (!planned) throw Error(t('task.session.noPlan'));
      phase.rule = planned;
    } else if (phase.kind === 'land')
      phase.rule =
        state.rules.find((rule) => rule.id === phase.rule.id) ?? phase.rule;
    const taskId = randomUUID();
    const receiptPath = target(root, '@local/tasks/' + taskId + '.json');
    const rulesFile = target(root, '@local/tasks/' + taskId + '-rules.json');
    const prompt = phasePrompt({
      phase,
      index,
      total: phases.length,
      description: type === 'land' ? '' : description,
      revision: revision ?? (source?.target ? { target: source.target } : undefined),
      pack: revision?.remote?.pack ?? source?.pack,
      archive: state.archive.state === 'missing' ? null : state.archive,
      rules: state.rules,
      docs: state.docs,
      receiptPath,
      rulesFile,
      submitMode: route === 'claude-cli' ? 'file' : 'tool',
      lang,
      changed: phase.changed,
      diff: phase.diff,
    });
    // AI 在这一步改了哪些基础文件：开始前记下指纹，结束后对比。
    const before = readArchive(root);
    const baseBefore = before ? fingerprintOf(root, before.files) : {};
    // 回执和规则详情只在这一步里用：aipart 读出来校验、存进 .aipart 后就没用了。
    // 成功、失败都删掉，tasks 目录空了也一起删；中断后接着做靠的是 task-progress.json。
    let step;
    try {
      step = await runPhase(root, phase, {
        ai,
        model: current,
        access,
        confirm,
        askUser: tracedAsk,
        onEvent: tracedEvent,
        route,
        prompt,
        receiptFile: receiptPath,
        rulesFile,
        rules: state.rules,
        revision,
        source,
        lang,
      });
    } finally {
      removeStepFiles([receiptPath, rulesFile]);
    }
    const { parsed, model: used } = step;
    current = used ?? current;
    if (phase.kind === 'review') {
      apply(root, reviewEdits(root, { changed: phase.changed, verdict: parsed.verdict, reason: parsed.reason }));
      // 确认没有影响检查方案：把这批改动记成新的基准，下次只看之后的改动。
      if (parsed.verdict === 'same') {
        const archive = readArchive(root);
        if (archive) apply(root, [...refreshEdits(root, archive), ...clearReviewEdits(root)]);
      }
      progress.done.push(phase.key);
      writeProgress(root, progress);
      results.push({ ...parsed, rules: [], files: [], unfinished: [] });
      clearProgress(root);
      return { receipt: mergeResults(results), model: current, phases, verdict: parsed.verdict, reason: parsed.reason };
    }
    if (phase.kind === 'analyze') {
      saveReceipt(root, parsed);
      onEvent?.({ type: 'done', lines: [t('task.session.archiveUpdated')] });
      progress.done.push(phase.key);
      writeProgress(root, progress);
      results.push(parsed);
      continue;
    }
    if (phase.kind === 'plan') {
      if (parsed.archive) saveReceipt(root, { rules: [], archive: parsed.archive });
      const { match } = parsed;
      const existing = match.id ? state.rules.find((item) => item.id === match.id) : null;
      const proposal = parsed.rules[0];
      // decide 返回 null 表示放弃；{ redirect } 表示改去处理已有规则；
      // 否则是 { mode, stages }，mode 决定新建、修改原规则、作为例外还是替换。
      const verdict = decide
        ? await decide({ rule: proposal, match, existing })
        : autoVerdict(match, proposal);
      recorder.recordDecision({ match, proposal, verdict });
      if (!verdict || verdict.redirect) {
        clearProgress(root);
        return { cancelled: !verdict, redirect: verdict?.redirect, match, existing, model: current, results };
      }
      planned = plannedRule(verdict, proposal, existing, source);
      if (revision && existing && planned.id === existing.id) planned.enabled = existing.enabled;
      if (verdict.mode === 'replace' && existing)
        // 替换：原规则先停用、撤掉检查，再落实新规则；原规则停用后可以在启/停规则里删除。
        apply(root, [saveRule(root, { ...existing, enabled: false, status: 'pending' }, existing)]);
      if (source) {
        const next = normalizeRule({ ...planned, status: 'pending', sourceIds: [...new Set([
          ...(existing?.id === planned.id ? existing.sourceIds ?? [] : []), source.packId, source.ruleId,
        ])].filter((id) => id !== planned.id) }, { root });
        apply(root, [saveRule(root, next, existing?.id === next.id ? existing : undefined), packageEdit(root, source.pack, {
          instance: source.instance, localRuleId: next.id, status: 'pending',
        })]);
        source = { ...source, target: rules(root).find((rule) => rule.id === next.id) };
        progress.sourceTarget = source.target;
      }
      progress.planned = planned;
      progress.replaced = verdict.mode === 'replace' ? existing?.id : undefined;
      progress.done.push(phase.key);
      writeProgress(root, progress);
      continue;
    }
    checkReceiptFiles(root, parsed, lang);
    if (phase.fromPlan && revision?.remote && (parsed.rules[0].status !== 'landed' || parsed.unfinished.length || results.some((step) => step.unfinished.length))) {
      clearProgress(root);
      return { receipt: mergeResults([...results, parsed]), model: current, phases, notSaved: true };
    }
    if (phase.kind === 'land' && (parsed.rules.some((rule) => rule.status !== 'landed') || parsed.unfinished.length || results.some((step) => step.unfinished.length))) {
      incomplete = true;
      for (const rule of parsed.rules) if (rule.status === 'landed') rule.status = 'pending';
    }
    // Only the proposal reviewed by the user may become the new public rule text.
    if (phase.fromPlan && (publishing || revision)) {
      for (const field of ['title', 'content', 'exceptions', 'decisions']) parsed.rules[0][field] = planned[field];
    }
    if (phase.fromPlan && !rules(root).some((rule) => rule.id === planned.id))
      for (const rule of parsed.rules) rule.enabledMissing = false;
    saveReceipt(root, parsed, {
      keepDesired: phase.kind === 'land' && !phase.fromPlan,
      source: phase.fromPlan ? source : undefined,
      revision: phase.fromPlan ? revision : undefined,
    });
    // AI 自己改了基础文件、又没有交新档案时，只把它改的那几个记成新基准，
    // 不然下次启动会把 AI 自己的改动当成项目变了。用户之前的改动不受影响，照样留给复核。
    if (!parsed.archive && before) {
      const touched = before.files.filter(
        (file) => (baseBefore[file] ?? null) !== (fingerprintOf(root, [file])[file] ?? null),
      );
      if (touched.length) {
        const archive = readArchive(root);
        if (archive) apply(root, refreshEdits(root, archive, touched));
      }
    }
    results.push(parsed);
    onEvent?.({
      type: 'done',
      lines: [
        ...parsed.rules.map((rule) =>
          rule.title +
          (rule.status === 'landed'
            ? rule.enabled
              ? ''
              : t('task.session.disabled')
            : rule.status === 'failed'
              ? t('task.session.failed')
              : t('task.session.pending')),
        ),
        ...(parsed.archive ? [t('task.session.archiveUpdated')] : []),
        ...(parsed.files.length
          ? [t('task.session.changed', { files: parsed.files })]
          : []),
        ...parsed.unfinished.map((item) => t('task.session.unfinished', { item })),
      ],
    });
    progress.done.push(phase.key);
    writeProgress(root, progress);
  }
  clearProgress(root);
  const merged = mergeResults(results);
  const touchedRuleIds = [...new Set([...(merged.rules ?? []).map((r) => r.id), planned?.id].filter(Boolean))];
  if (touchedRuleIds.length || description) {
    try {
      recorder.save({ ruleIds: touchedRuleIds, summary: description ?? '' });
    } catch {
      // 轨迹落盘失败不影响主流程
    }
  }
  return { receipt: merged, model: current, phases, ...(incomplete ? { notSaved: true } : {}) };
}
