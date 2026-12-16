import fs from 'node:fs';
import { change, read, target } from './files.js';
import { locales, t, translator } from '../i18n/index.js';

export const agentsPath = 'AGENTS.md';
export const claudePath = 'CLAUDE.md';
export const guidePath = 'docs/DEVELOPMENT.md';
export const changelogPath = 'CHANGELOG.md';
export const claudeEntry = '@AGENTS.md';

export const requiredPaths = [agentsPath, claudePath, guidePath, changelogPath];

// 可选目录的结构与语言无关，标题、说明和 README 正文在 project.docs.optional 下。
const optionalLayout = {
  'exec-plans': {
    key: 'execPlans',
    default: true,
    dirs: ['docs/exec-plans/active', 'docs/exec-plans/completed'],
    readme: 'docs/exec-plans/README.md',
    extra: ['docs/exec-plans/active/.gitkeep', 'docs/exec-plans/completed/.gitkeep'],
    path: 'docs/exec-plans/',
  },
  'product-specs': {
    key: 'productSpecs',
    default: false,
    dirs: ['docs/product-specs'],
    readme: 'docs/product-specs/README.md',
    extra: [],
    path: 'docs/product-specs/',
  },
  'design-docs': {
    key: 'designDocs',
    default: false,
    dirs: ['docs/design-docs'],
    readme: 'docs/design-docs/README.md',
    extra: [],
    path: 'docs/design-docs/',
  },
};

const row = (cells) => '| ' + cells.join(' | ') + ' |';
const optionalText = (name, field, tr = t) =>
  tr('project.docs.optional.' + optionalLayout[name].key + '.' + field);

// label、description 是界面文字，读取时按当前界面语言取。
export const optionalDocs = Object.fromEntries(
  Object.entries(optionalLayout).map(([name, layout]) => [
    name,
    {
      get label() {
        return optionalText(name, 'label');
      },
      get description() {
        return optionalText(name, 'description');
      },
      default: layout.default,
      dirs: layout.dirs,
    },
  ]),
);

// 可选目录要写入的文件，正文用项目语言。
export function optionalFiles(name, lang) {
  const layout = optionalLayout[name];
  return {
    [layout.readme]: optionalText(name, 'readme', translator(lang)),
    ...Object.fromEntries(layout.extra.map((file) => [file, ''])),
  };
}

export const docNames = Object.keys(optionalDocs);
export const defaultDocs = docNames.filter((name) => optionalDocs[name].default);

export function validateDocs(names) {
  if (!Array.isArray(names) || names.some((n) => !docNames.includes(n)))
    throw Error(t('project.errors.invalidDocs', { names: docNames.join(' / ') }));
  return docNames.filter((name) => names.includes(name));
}

const docRows = (selected, tr) =>
  [
    row([guidePath, tr('project.docs.agents.rows.development')]),
    ...selected.map((name) =>
      row([optionalLayout[name].path, optionalText(name, 'row', tr)]),
    ),
    row([changelogPath, tr('project.docs.agents.rows.changelog')]),
  ].join('\n');

const bullets = (lines) => lines.map((line) => '- ' + line);

// 开发流程：按勾选的可选目录拼出来。产品需求和执行计划都没勾时不分大小，只要求记 CHANGELOG。
function flowSection(selected, a) {
  const plans = selected.includes('exec-plans');
  const specs = selected.includes('product-specs');
  const f = (key, params) => a('flow.' + key, params);
  const steps = [
    ...(specs ? [f('spec')] : []),
    ...(plans ? [f('plan')] : []),
    plans ? f('code') : f('codePlain'),
    f('finish', { plans, specs }),
  ];
  return [
    '## ' + f('title'),
    '',
    f('intro') + (plans ? f('resume') : ''),
    '',
    ...(plans || specs
      ? [
          f('small'),
          '',
          f('request'),
          '',
          ...steps.map((step, i) => i + 1 + '. ' + step),
          '',
          f('listDocs'),
        ]
      : [f('changelogOnly'), '', f('listDocsPlain')]),
  ];
}

export function agentsTemplate(selected, lang) {
  const tr = translator(lang);
  const a = (key, params) => tr('project.docs.agents.' + key, params);
  const header = (cells) => [row(cells), row(cells.map(() => '---'))];
  return [
    '# ' + tr('project.projectName'),
    '',
    a('intro'),
    '',
    '## ' + a('docsTitle'),
    '',
    ...header(a('docsHeader')),
    docRows(selected, tr),
    '',
    '## ' + a('workTitle'),
    '',
    ...bullets([a('readFirst'), ...a('work')]),
    '',
    ...flowSection(selected, a),
    '',
    '## ' + a('changelogTitle'),
    '',
    ...bullets(a('changelog')),
    '',
  ].join('\n');
}

const developmentSections = [
  'structure',
  'routes',
  'api',
  'components',
  'example',
  'patterns',
  'rules',
];

export function developmentTemplate(lang) {
  const tr = translator(lang);
  const d = (key) => tr('project.docs.development.' + key);
  return [
    '# ' + d('title'),
    '',
    d('intro'),
    '',
    ...developmentSections.flatMap((name) => [
      '## ' + d('sections.' + name + '.title'),
      '',
      d('sections.' + name + '.body'),
      '',
    ]),
  ].join('\n');
}

export const changelogTemplate = (lang) =>
  '# ' + translator(lang)('project.docs.changelog.title') + '\n';

const managed = (id) => ({
  start: '<!-- aipart:' + id + ' -->',
  end: '<!-- /aipart:' + id + ' -->',
});

export function legacyMarkers(text) {
  return ['rules', 'entry'].filter((id) => {
    const { start } = managed(id);
    return (text ?? '').includes(start);
  });
}

export function stripLegacy(text) {
  let result = text ?? '';
  let removed = false;
  for (const id of ['rules', 'entry']) {
    const { start, end } = managed(id);
    const i = result.indexOf(start);
    if (i < 0) continue;
    const j = result.indexOf(end, i);
    if (j < 0) return { text: result, stripped: false, broken: id };
    result = result.slice(0, i) + result.slice(j + end.length);
    removed = true;
  }
  if (!removed) return { text: result, stripped: false };
  result = result.replace(/^\n+/, '').replace(/\n{3,}/g, '\n\n').replace(/\n+$/, '\n');
  return { text: result, stripped: true };
}

export function hasClaudeEntry(text) {
  return /^@(?:\.\/)?AGENTS\.md\s*$/m.test(text ?? '');
}

function claudeText(current) {
  const { text } = stripLegacy(current);
  if (hasClaudeEntry(text)) return text;
  return (text.trim() ? text.replace(/\n*$/, '\n\n') : '') + claudeEntry + '\n';
}

export function docEdits(root, selected, lang) {
  const edits = [];
  const agents = read(root, agentsPath);
  if (agents === null)
    edits.push(change(root, agentsPath, agentsTemplate(selected, lang)));
  else {
    const { text } = stripLegacy(agents);
    const after = text.trim() ? text : agentsTemplate(selected, lang);
    edits.push(change(root, agentsPath, after));
  }
  const claude = claudeText(read(root, claudePath));
  edits.push(change(root, claudePath, claude));
  if (read(root, guidePath) === null)
    edits.push(change(root, guidePath, developmentTemplate(lang)));
  if (read(root, changelogPath) === null)
    edits.push(change(root, changelogPath, changelogTemplate(lang)));
  for (const name of selected)
    for (const [file, body] of Object.entries(optionalFiles(name, lang)))
      if (read(root, file) === null) edits.push(change(root, file, body));
  return edits;
}

export function docIssues(root, selected) {
  const issues = [];
  for (const name of requiredPaths)
    if (!fs.statSync(target(root, name), { throwIfNoEntry: false })?.isFile())
      issues.push(t('project.issues.missing', { name }));
  if (
    fs.existsSync(target(root, claudePath)) &&
    !hasClaudeEntry(read(root, claudePath))
  )
    issues.push(t('project.issues.claudeEntry', { file: claudePath, entry: claudeEntry }));
  const legacy = legacyMarkers(read(root, agentsPath));
  if (legacy.length)
    issues.push(t('project.issues.legacy', { file: agentsPath }));
  for (const name of selected)
    for (const dir of optionalDocs[name].dirs)
      if (!fs.statSync(target(root, dir), { throwIfNoEntry: false })?.isDirectory())
        issues.push(t('project.issues.missingDir', { dir }));
  return issues;
}

// 每种语言骨架里的占位标记，项目用哪种语言创建都能认出来。
const placeholderMarks = locales.flatMap((lang) => {
  const tr = translator(lang);
  return [tr('project.placeholder'), tr('project.projectName')];
});

export function placeholderFiles(root) {
  return [agentsPath, guidePath].filter((name) => {
    const text = read(root, name) ?? '';
    return placeholderMarks.some((mark) => text.includes(mark));
  });
}
