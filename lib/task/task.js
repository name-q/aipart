import { normalizeRule } from '../project/rules.js';
import { normalizeArchive } from '../project/archive.js';
import { read } from '../project/files.js';
import { t, translator } from '../i18n/index.js';

// 任务说明、回执格式和校验提示都用项目语言（lang），由调用方传入 projectLanguage(root)。
export const systemPrompt = (lang) => translator(lang)('task.system').join('\n');

export const askNote = (lang) => {
  const tr = translator(lang);
  return { tool: tr('task.ask.tool'), none: tr('task.ask.none') };
};

// 不传 lang 时用当前界面语言，用于界面上的步骤名。
// 落实规则的步骤按这次要做的事命名：停用、启用，或者调整级别。
// action 只用在界面上；交给 AI 的任务说明里统一写「落实规则」。
const landAction = (phase) =>
  phase.action ?? (phase.fromPlan ? 'land' : phase.rule?.enabled === false ? 'disable' : 'land');

export const phaseLabel = (phase, lang, { forAI = false } = {}) => {
  const tr = translator(lang);
  if (phase.kind !== 'land') return tr('task.labels.' + phase.kind);
  const label = tr('task.labels.' + (forAI ? 'land' : landAction(phase)));
  return tr('task.labels.withRule', { label, title: phase.rule.title });
};

// 规则多时只发摘要：序号、标题、约定的开头、范围和状态。详情让 AI 按序号去查。
const summaryLimit = 120;
export const ruleSummary = (rule) => ({
  id: rule.id,
  title: rule.title,
  content: rule.content.length > summaryLimit ? rule.content.slice(0, summaryLimit) + '…' : rule.content,
  scope: rule.scope,
  enabled: rule.enabled,
  status: rule.status,
});

export const ruleDetail = (rule) => brief(rule);

const brief = (rule) => ({
  id: rule.id,
  title: rule.title,
  content: rule.content,
  exceptions: rule.exceptions,
  decisions: rule.decisions,
  scope: rule.scope,
  enabled: rule.enabled,
  stages: rule.stages,
  notes: rule.notes,
  status: rule.status,
  landed: rule.landed,
});

// 回执格式的 JSON 结构固定在代码里，说明文字按语言取。
const quote = JSON.stringify;

const archiveFormat = (r) => `"archive": {
    "files": [${quote(r('archive.files'))}],
    "summary": ${quote(r('archive.summary'))},
    "checks": [{ "tool": ${quote(r('archive.tool'))}, "stages": ["code"], "files": [${quote(r('archive.config'))}] }]
  }`;

const ruleFields = (r, stages) => `"id": ${quote(r('rule.id'))},
      "title": ${quote(r('rule.title'))},
      "content": ${quote(r('rule.content'))},
      "exceptions": ${quote(r('rule.exceptions'))},
      "decisions": ${quote(r('rule.decisions'))},
      "scope": ${quote(r('rule.scope'))},
      "stages": ${stages},`;

const notesFormat = (r, key) => `"notes": {
        "code": ${quote(r(key + '.code'))},
        "commit": ${quote(r(key + '.commit'))},
        "ci": ${quote(r(key + '.ci'))}
      }`;

const ruleFormat = (r) => `{
      ${ruleFields(r, '{ "code": "warn", "commit": "error", "ci": false }')}
      ${notesFormat(r, 'notes')},
      "landed": {
        "summary": ${quote(r('landed.summary'))},
        "files": [${quote(r('landed.files'))}],
        "verify": ${quote(r('landed.verify'))}
      },
      "status": "landed"
    }`;

const ruleReceipt = (r, note) =>
  `{\n  "rules": [\n    ${ruleFormat(r)}\n  ],\n  ${archiveFormat(r)},\n  "files": [${quote(r('changedFiles'))}],\n  "unfinished": [${quote(r('unfinished'))}]\n}\n\n${note}${r('levelNote')}`;

const planFormat = (r) => `{
  "match": { "type": "new", "id": ${quote(r('match.id'))}, "reason": ${quote(r('match.reason'))} },
  "rules": [
    {
      ${ruleFields(r, '{ "code": "error", "commit": "warn", "ci": false }')}
      ${notesFormat(r, 'planNotes')}
    }
  ],
  ${archiveFormat(r)},
  "unfinished": [${quote(r('unclear'))}]
}

${r('planNote')}`;

const reviewFormat = (r) => `{
  "verdict": "same",
  "reason": ${quote(r('review.reason'))}
}

${r('review.note')}`;

const formats = {
  analyze: (r) =>
    `{\n  ${archiveFormat(r)},\n  "unfinished": [${quote(r('unclear'))}]\n}`,
  review: reviewFormat,
  docs: (r) =>
    `{\n  "files": [${quote(r('changedFiles'))}],\n  "unfinished": [${quote(r('unfinished'))}]\n}`,
  checks: (r) => ruleReceipt(r, ''),
  plan: planFormat,
  land: (r) => ruleReceipt(r, r('landNote')),
};

const formatFor = (kind, lang) => {
  const tr = translator(lang);
  return formats[kind]((key) => tr('task.receipt.' + key));
};

const accepts = {
  analyze: { archive: true },
  review: {},
  docs: { files: true },
  checks: { rules: true, archive: true, files: true },
  plan: { rules: true, archive: true },
  land: { rules: true, archive: true, files: true },
};

export const readOnlyPhases = new Set(['analyze', 'review', 'plan']);

// 需要先分析项目的档案状态：还没有档案、旧版档案、复核后确认检查方案变了。
// review（基础文件变了还没复核）在任务开始前先复核，见 planPhases 的 review 参数。
const needsAnalyze = (state) => ['missing', 'outdated', 'drift'].includes(state);

const desired = (rule) =>
  'land:' + rule.id + ':' + JSON.stringify([rule.enabled, rule.stages]);

export function planPhases(
  type,
  { archiveState, placeholders, rules = [], target },
) {
  // 只复核基础文件的改动：空闲时在后台跑，或者任务开始前先确认档案是否还可信。
  if (type === 'review') return [{ key: 'review', kind: 'review' }];
  const analyze = needsAnalyze(archiveState) ? [{ key: 'analyze', kind: 'analyze' }] : [];
  if (type === 'land') {
    const rule = rules.find((item) => item.id === target);
    if (!rule) throw Error(t('task.session.noRule'));
    return [...analyze, { key: desired(rule), kind: 'land', rule }];
  }
  if (type === 'init')
    return [
      { key: 'analyze', kind: 'analyze' },
      { key: 'docs', kind: 'docs' },
      { key: 'checks', kind: 'checks' },
    ];
  if (type === 'rule')
    return [
      ...analyze,
      { key: 'plan', kind: 'plan' },
      { key: 'land:new', kind: 'land', fromPlan: true },
    ];
  const phases = [...analyze];
  if (placeholders) phases.push({ key: 'docs', kind: 'docs' });
  for (const rule of rules)
    if (rule.status !== 'landed' || rule.broken)
      phases.push({ key: desired(rule), kind: 'land', rule });
  if (!phases.length) phases.push({ key: 'analyze', kind: 'analyze' });
  return phases;
}

export function phasePrompt({
  phase,
  index,
  total,
  description,
  revision,
  pack,
  archive,
  rules = [],
  docs = [],
  receiptPath,
  rulesFile,
  submitMode = 'file',
  lang,
  changed = [],
  diff = '',
}) {
  const { kind } = phase;
  const tr = translator(lang);
  const p = (key, params) => tr('task.prompt.' + key, params);
  const sections = [
    p('header', { label: phaseLabel(phase, lang, { forAI: true }), step: index + 1, total }),
    total > 1 ? p('multiStep') : '',
    description && kind !== 'land'
      ? p(kind === 'plan' ? 'userRule' : 'userDescription') + description
      : '',
    archive
      ? p(kind === 'analyze' ? 'lastArchive' : 'archive') +
        JSON.stringify({
          files: archive.files,
          summary: archive.summary,
          checks: archive.checks,
        })
      : '',
  ];
  if (kind === 'checks')
    sections.push(p('currentRules') + JSON.stringify(rules.map(brief)));
  if (kind === 'plan') {
    sections.push(
      rules.length
        ? p('ruleSummaries') + JSON.stringify(rules.map(ruleSummary))
        : p('noRules'),
    );
    if (rules.length)
      sections.push(submitMode === 'tool' ? p('ruleDetailsTool') : p('ruleDetailsFile', { file: rulesFile }));
  }
  if (kind === 'land') {
    // 停用的规则保留原来的级别，方便重新启用；交给 AI 时一律按不拦截处理，免得两者矛盾。
    const target = phase.rule.enabled === false ? { ...brief(phase.rule), stages: {} } : brief(phase.rule);
    sections.push(p('targetRule') + JSON.stringify(target));
    if (phase.rule.enabled === false) sections.push(p('targetDisabled'));
    const others = rules.filter((rule) => rule.id !== phase.rule.id);
    if (others.length)
      sections.push(p('otherRules', { titles: others.map((rule) => rule.title) }));
  }
  if (kind === 'plan' || kind === 'land') {
    if (revision) {
      sections.push(p(revision.remote ? 'upgrade' : 'modify'), JSON.stringify({
        local: brief(revision.target), version: revision.remote?.link.version, localChanges: revision.remote?.dirty,
      }));
    }
    if (pack) {
      const sample = (items) => {
        if (!Array.isArray(items)) return [];
        const raw = JSON.stringify(items);
        return raw.length <= 6000 ? items : raw.slice(0, 6000);
      };
      sections.push(p('reference'), JSON.stringify({
        version: pack.version, guide: typeof pack.guide_md === 'string' ? pack.guide_md.slice(0, 32000) : '',
        diffs: sample(pack.changes), snippets: sample(pack.files),
        conversation: sample(pack.trace?.conversation),
      }));
    }
  }
  if (kind === 'docs') sections.push(p('docs', { docs }));
  if (kind === 'review') {
    sections.push(p('changedFiles', { files: changed }));
    sections.push(diff ? p('diff') + '\n' + diff : p('noDiff'));
  }
  sections.push(p('steps') + '\n' + tr('task.steps.' + kind).join('\n'));
  sections.push(p('format') + '\n' + formatFor(kind, lang));
  sections.push(
    submitMode === 'tool' ? p('submitTool') : p('writeTo') + receiptPath,
  );
  return sections.filter(Boolean).join('\n\n');
}

export const phaseFormat = (phase, lang) => formatFor(phase.kind, lang);

// 只替换 aipart 追加的最后一行，不能匹配规则正文里的同名文字。
export const receiptLine = (lang) =>
  new RegExp(
    translator(lang)('task.prompt.writeTo').replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '.+$',
  );

function stringList(value, name, tr, max = 200) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > max)
    throw Error(tr('task.errors.stringList', { name }));
  return value
    .filter((item) => typeof item === 'string' && item.trim())
    .map((item) => item.trim().slice(0, 500));
}

export function parseReceipt(root, value, lang) {
  const tr = translator(lang);
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw Error(tr('task.errors.notObject'));
  const source = Array.isArray(value.rules) ? value.rules : [];
  if (source.length > 50) throw Error(tr('task.errors.tooManyRules'));
  const seen = new Set();
  const rules = source.map((raw) => {
    const rule = normalizeRule(raw, { root, tr });
    if (seen.has(rule.id)) throw Error(tr('task.errors.duplicateId'));
    seen.add(rule.id);
    if (typeof raw?.enabled !== 'boolean') rule.enabledMissing = true;
    return rule;
  });
  return {
    rules,
    archive: value.archive ? normalizeArchive(value.archive, tr) : null,
    files: stringList(value.files, 'files', tr),
    unfinished: stringList(value.unfinished, 'unfinished', tr, 50),
  };
}

export const matchTypes = ['new', 'same', 'update', 'conflict'];

// 设计新规则时 AI 判断这条约定和已有规则的关系；序号必须是现有规则的。
function parseMatch(raw, rules, tr) {
  if (!raw || typeof raw !== 'object') throw Error(tr('task.errors.noMatch'));
  if (!matchTypes.includes(raw.type)) throw Error(tr('task.errors.matchType'));
  if (raw.type === 'new') return { type: 'new' };
  const rule = rules.find((item) => item.id === raw.id);
  if (!rule) throw Error(tr('task.errors.matchId', { id: String(raw.id) }));
  const reason = typeof raw.reason === 'string' ? raw.reason.trim().slice(0, 500) : '';
  return { type: raw.type, id: rule.id, no: rule.no, reason };
}

export function parsePhase(root, phase, value, lang, { rules = [] } = {}) {
  const tr = translator(lang);
  let input = value;
  if (phase.kind === 'land' && value && Array.isArray(value.rules)) {
    if (value.rules.length !== 1)
      throw Error(tr('task.errors.landOnlyTarget'));
    const target = phase.rule;
    input = {
      ...value,
      rules: [
        {
          title: target.title,
          content: target.content,
          exceptions: target.exceptions,
          decisions: target.decisions,
          scope: target.scope,
          ...value.rules[0],
          id: target.id,
          enabled: target.enabled,
          stages: target.stages,
        },
      ],
    };
  }
  const parsed = parseReceipt(root, input, lang);
  const allowed = accepts[phase.kind];
  const result = {
    rules: allowed.rules ? parsed.rules : [],
    archive: allowed.archive ? parsed.archive : null,
    files: allowed.files ? parsed.files : [],
    unfinished: parsed.unfinished,
  };
  if (phase.kind === 'analyze' && !result.archive)
    throw Error(tr('task.errors.noArchive'));
  if (phase.kind === 'review') {
    if (!['same', 'drift'].includes(value?.verdict)) throw Error(tr('task.errors.reviewVerdict'));
    result.verdict = value.verdict;
    result.reason = typeof value.reason === 'string' ? value.reason.trim().slice(0, 300) : '';
  }
  if (phase.kind === 'plan') result.match = parseMatch(value?.match, rules, tr);
  if (phase.kind === 'plan' && result.rules.length !== 1)
    throw Error(tr('task.errors.planOneRule'));
  if (phase.kind === 'plan')
    for (const rule of result.rules) {
      rule.status = 'pending';
      rule.landed = null;
      delete rule.error;
    }
  if (phase.kind === 'land' && !result.rules.length)
    throw Error(tr('task.errors.landEmpty'));
  return result;
}

export function mergeResults(results) {
  const rules = new Map();
  let archive = null;
  const files = new Set();
  const unfinished = [];
  for (const result of results) {
    for (const rule of result.rules) rules.set(rule.id, rule);
    if (result.archive) archive = result.archive;
    for (const file of result.files) files.add(file);
    unfinished.push(...result.unfinished);
  }
  return {
    rules: [...rules.values()],
    archive,
    files: [...files],
    unfinished,
  };
}

export function checkReceiptFiles(root, receipt, lang) {
  for (const rule of receipt.rules) {
    const missing = (rule.landed?.files ?? []).filter(
      (file) => read(root, file) === null,
    );
    if (rule.status !== 'failed' && missing.length) {
      rule.status = 'failed';
      rule.error = translator(lang)('task.errors.missingFiles', { files: missing });
    }
  }
  return receipt;
}
