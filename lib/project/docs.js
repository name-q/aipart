import fs from 'node:fs';
import { change, read, target } from './files.js';

export const agentsPath = 'AGENTS.md';
export const claudePath = 'CLAUDE.md';
export const guidePath = 'docs/DEVELOPMENT.md';
export const changelogPath = 'CHANGELOG.md';
export const claudeEntry = '@AGENTS.md';

export const requiredPaths = [agentsPath, claudePath, guidePath, changelogPath];

const plansReadme = `# 执行计划

需求跨多个模块，或一次会话做不完时，在这里留一份计划，接手的人不用翻聊天记录。

- 进行中的放在 \`active/\`，文件名为 \`<日期>-<分支名>-<需求名>.md\`。
- 写目标、步骤清单、决定和原因、未解决的问题。
- 每完成一步就更新进度。中途停下时，写明下一步做什么。
- 完成后移到 \`completed/\`，在 CHANGELOG 对应条目附上链接。
- 计划里得出的长期约定，补进 \`docs/DEVELOPMENT.md\`。
`;

const productReadme = `# 产品需求

一个需求一份文档，文件名为 \`<日期>-<需求名>.md\`。写清背景、要解决的问题、验收标准。

需求改变后同步更新本文档。已上线的需求保留原文件，用新的文档记录后续变更。
`;

const designReadme = `# 设计稿

放设计说明和设计稿链接，不直接放大文件。

记录视觉规范、交互说明，以及设计稿对应的产品需求文档。设计变更时补充说明变更内容。
`;

export const optionalDocs = {
  'exec-plans': {
    label: '执行计划',
    description: '跨会话的需求记录目标、步骤和决定',
    default: true,
    dirs: ['docs/exec-plans/active', 'docs/exec-plans/completed'],
    files: {
      'docs/exec-plans/README.md': plansReadme,
      'docs/exec-plans/active/.gitkeep': '',
      'docs/exec-plans/completed/.gitkeep': '',
    },
    row: '| docs/exec-plans/ | 执行计划：进行中的在 active/，完成的在 completed/ |',
  },
  'product-specs': {
    label: '产品需求',
    description: '一个需求一份文档，记录背景和验收标准',
    default: false,
    dirs: ['docs/product-specs'],
    files: { 'docs/product-specs/README.md': productReadme },
    row: '| docs/product-specs/ | 产品需求：背景、目标、验收标准 |',
  },
  'design-docs': {
    label: '设计稿',
    description: '设计说明和设计稿链接',
    default: false,
    dirs: ['docs/design-docs'],
    files: { 'docs/design-docs/README.md': designReadme },
    row: '| docs/design-docs/ | 设计说明和设计稿链接 |',
  },
};

export const docNames = Object.keys(optionalDocs);
export const defaultDocs = docNames.filter((name) => optionalDocs[name].default);

export function validateDocs(names) {
  if (!Array.isArray(names) || names.some((n) => !docNames.includes(n)))
    throw Error('可选文档只能是 ' + docNames.join(' / '));
  return docNames.filter((name) => names.includes(name));
}

const docRows = (selected) =>
  [
    '| docs/DEVELOPMENT.md | 开发规范和团队规则：目录结构、路由、接口、公共方法、范例页面、常见写法、规则及其检查方式 |',
    ...selected.map((name) => optionalDocs[name].row),
    '| CHANGELOG.md | 迭代变更记录 |',
  ].join('\n');

export function agentsTemplate(selected) {
  return [
    '# <项目名>',
    '',
    '待补充：一两句话说明项目做什么、用什么技术。',
    '',
    '## 文档',
    '',
    '| 路径 | 内容 |',
    '| --- | --- |',
    docRows(selected),
    '',
    '## 工作方式',
    '',
    '- 开始任务前先读 docs/DEVELOPMENT.md' +
      (selected.includes('exec-plans')
        ? '，再看 docs/exec-plans/active/ 里有没有同一需求的计划，有就接着做'
        : '') +
      '。',
    '- 新增数据转换、接口调用、公共方法或图片处理前，先查项目已有实现；有影响行为的歧义时问业务方。',
    '- 沿用开发规范里的目录、公共方法和范例页面写法，不另起一套。',
    '- 文档和代码不一致时，以代码为准修正文档，并在回复里说明。',
    '- 能用工具检查的约定，告诉开发者用 aipart 登记成规则，不要只写在文档里。',
    '',
    '## 写在哪里',
    '',
    '接手的人看不到之前的对话，只能读仓库。按内容放到对应位置：',
    '',
    '| 内容 | 位置 | 何时写 |',
    '| --- | --- | --- |',
    '| 以后都要遵循的写法和约定 | docs/DEVELOPMENT.md 对应小节，附一个可定位的示例路径 | 出现时就补 |',
    '| 这一轮做了什么 | CHANGELOG.md | 每个需求完成时 |',
    ...(selected.includes('exec-plans')
      ? [
          '| 目标、步骤、决定和原因、未解决的问题 | docs/exec-plans/active/ | 需求跨多个模块，或一次会话做不完时 |',
        ]
      : []),
    '| 对话原文、密钥、真实用户数据 | 不写入仓库 | — |',
    '',
    '小改动只记 CHANGELOG，不写计划。',
    ...(selected.includes('exec-plans')
      ? [
          '',
          '## 执行计划',
          '',
          '- 文件名为 `<日期>-<分支名>-<需求名>.md`，写目标、步骤清单、决定和原因、未解决的问题。',
          '- 每完成一步就更新进度。中途停下时，写明下一步做什么。',
          '- 完成后移到 completed/，在 CHANGELOG 对应条目附上链接。',
          '- 计划里得出的长期约定，补进 docs/DEVELOPMENT.md，不只留在计划里。',
        ]
      : []),
    '',
    '## 变更记录',
    '',
    '- 小节标题为 `## <日期> <分支名>`，分支名就是迭代号，例如 `## 2026-11-26 147`。',
    '- 当前分支已经有小节时，写进最新的那一节。没有时，在文件顶部新建一节，保留历史小节。',
    '- 一直在同一个分支上开发、最新小节已超过两周时，用当天日期另起一节。',
    '- 每个需求记一条，写清需求名和这一轮做了什么。同一需求在本迭代内继续开发时，补充到原条目。',
    '',
  ].join('\n');
}

export const developmentTemplate = [
  '# 开发规范',
  '',
  '开始任务前先读这一份，再看与任务相关的代码。每条约定附一个可以定位的路径，没有依据的写「未发现」。',
  '',
  '## 项目结构',
  '',
  '待补充：主要目录和各自的职责。',
  '',
  '## 路由',
  '',
  '待补充：在哪里维护，如何从 URL 找到页面入口。',
  '',
  '## 接口',
  '',
  '待补充：在哪里定义，如何调用，请求层怎么封装。',
  '',
  '## 公共组件和方法',
  '',
  '待补充：分别放在哪里，已经有哪些。',
  '',
  '## 范例页面',
  '',
  '待补充：哪个页面最适合当范例，它的目录和代码结构。',
  '',
  '## 常见写法',
  '',
  '待补充：表单、列表、错误处理等场景在本项目里的写法。',
  '',
  '## 团队规则',
  '',
  '待补充：每条启用中的规则的约定、例外，以及它在编写、提交、CI 中由什么检查拦截。停用的规则不写在这里。新的约定用 aipart 登记成规则。',
  '',
].join('\n');

export const changelogTemplate = '# 变更记录\n';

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

export function docEdits(root, selected) {
  const edits = [];
  const agents = read(root, agentsPath);
  if (agents === null)
    edits.push(change(root, agentsPath, agentsTemplate(selected)));
  else {
    const { text } = stripLegacy(agents);
    const after = text.trim() ? text : agentsTemplate(selected);
    edits.push(change(root, agentsPath, after));
  }
  const claude = claudeText(read(root, claudePath));
  edits.push(change(root, claudePath, claude));
  if (read(root, guidePath) === null)
    edits.push(change(root, guidePath, developmentTemplate));
  if (read(root, changelogPath) === null)
    edits.push(change(root, changelogPath, changelogTemplate));
  for (const name of selected)
    for (const [file, body] of Object.entries(optionalDocs[name].files))
      if (read(root, file) === null) edits.push(change(root, file, body));
  return edits;
}

export function docIssues(root, selected) {
  const issues = [];
  for (const name of requiredPaths)
    if (!fs.statSync(target(root, name), { throwIfNoEntry: false })?.isFile())
      issues.push('缺少 ' + name);
  if (
    fs.existsSync(target(root, claudePath)) &&
    !hasClaudeEntry(read(root, claudePath))
  )
    issues.push(claudePath + ' 没有引用 ' + claudeEntry);
  const legacy = legacyMarkers(read(root, agentsPath));
  if (legacy.length)
    issues.push(
      agentsPath + ' 里还有旧版 aipart 标记，请运行 aipart init 清理',
    );
  for (const name of selected)
    for (const dir of optionalDocs[name].dirs)
      if (!fs.statSync(target(root, dir), { throwIfNoEntry: false })?.isDirectory())
        issues.push('缺少目录 ' + dir + '/');
  return issues;
}

export function placeholderFiles(root) {
  return [agentsPath, guidePath].filter((name) =>
    /待补充|<项目名>/.test(read(root, name) ?? ''),
  );
}
