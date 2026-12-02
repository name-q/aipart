import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, change, json, read, recover, target } from '../lib/project/files.js';
import { init } from '../lib/project/project.js';
import { normalizeRule, rules, saveRule, snapshot } from '../lib/project/rules.js';
import { archiveEdits } from '../lib/project/archive.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

function seedArchive(root) {
  apply(
    root,
    archiveEdits(root, {
      commit: '',
      files: [],
      summary: '测试项目',
      checks: [],
    }),
  );
}

test('初始化创建文档骨架，重复运行不改动已有内容', (t) => {
  const root = fixture(t);
  apply(root, init(root, 'claude'));
  for (const name of [
    'AGENTS.md',
    'CLAUDE.md',
    'docs/DEVELOPMENT.md',
    'CHANGELOG.md',
    'docs/exec-plans/README.md',
    'docs/exec-plans/active/.gitkeep',
    'docs/exec-plans/completed/.gitkeep',
  ])
    assert.ok(fs.statSync(path.join(root, name)).isFile(), name);
  assert.equal(read(root, 'CLAUDE.md'), '@AGENTS.md\n');
  assert.match(read(root, 'AGENTS.md'), /^# <项目名>\n/);
  assert.match(read(root, 'AGENTS.md'), /## 执行计划/);
  assert.match(read(root, 'docs/DEVELOPMENT.md'), /## 团队规则/);
  assert.doesNotMatch(read(root, 'AGENTS.md'), /aipart:/);
  assert.equal(
    init(root, 'claude').filter((e) => e.before !== e.after).length,
    0,
  );
  fs.writeFileSync(
    path.join(root, 'AGENTS.md'),
    read(root, 'AGENTS.md').replace('待补充', '门店后台'),
  );
  assert.equal(
    init(root, 'claude', true).filter((e) => e.before !== e.after).length,
    0,
  );
  assert.match(read(root, 'AGENTS.md'), /门店后台/);
  seedArchive(root);
  assert.deepEqual(snapshot(root).issues, []);
});

test('清理旧版标记并保留人工内容，未勾选的目录不检查', (t) => {
  const root = fixture(t);
  fs.writeFileSync(
    path.join(root, 'AGENTS.md'),
    '项目说明\n\n<!-- aipart:rules -->\n旧规则\n<!-- /aipart:rules -->\n',
  );
  fs.writeFileSync(
    path.join(root, 'CLAUDE.md'),
    '自定义\n<!-- aipart:entry -->\n@AGENTS.md\n<!-- /aipart:entry -->\n',
  );
  apply(root, init(root, 'claude', false, []));
  assert.equal(read(root, 'AGENTS.md'), '项目说明\n');
  assert.equal(read(root, 'CLAUDE.md'), '自定义\n\n@AGENTS.md\n');
  assert.equal(fs.existsSync(path.join(root, 'docs/exec-plans')), false);
  seedArchive(root);
  assert.deepEqual(snapshot(root).issues, []);
  apply(root, init(root, 'claude', false, ['exec-plans']));
  fs.rmSync(path.join(root, 'docs/exec-plans/active'), { recursive: true });
  assert.deepEqual(snapshot(root).issues, ['缺少目录 docs/exec-plans/active/']);
});

test('开关规则只保存期望状态，等待 AI 落地', (t) => {
  const root = fixture(t);
  apply(root, init(root, 'openai'));
  seedArchive(root);
  fs.writeFileSync(path.join(root, '.eslintrc.json'), '{"rules":{}}');
  const rule = normalizeRule(
    {
      title: '调试语句',
      content: '提交前清理调试语句',
      stages: { code: 'warn' },
      landed: { summary: 'ESLint', files: ['.eslintrc.json'], verify: '' },
      status: 'landed',
    },
    { root },
  );
  apply(root, [saveRule(root, rule)]);
  assert.deepEqual(snapshot(root).issues, []);
  const next = { ...rule, enabled: false, status: 'pending' };
  apply(root, [saveRule(root, next, rule)]);
  assert.match(read(root, '.eslintrc.json'), /^\{"rules":\{\}\}$/);
  assert.deepEqual(snapshot(root).issues, ['待落地：调试语句']);
  assert.equal(rules(root)[0].status, 'pending');
});

test('过期预览拒绝覆盖新修改，中断的写入可以恢复', (t) => {
  const root = fixture(t);
  apply(root, init(root, 'deepseek'));
  const edit = change(root, 'one.txt', 'A');
  fs.writeFileSync(path.join(root, 'one.txt'), 'B');
  assert.throws(() => apply(root, [edit]), /变化/);
  fs.writeFileSync(
    target(root, '@local/transaction.json'),
    json([{ name: 'one.txt', before: '原文', after: 'B' }]),
  );
  recover(root);
  assert.equal(read(root, 'one.txt'), '原文');
});

test('验证失败时恢复待审文件和旧配置', (t) => {
  const root = fixture(t);
  apply(root, init(root, 'deepseek'));
  fs.writeFileSync(path.join(root, 'pending.json'), '等待确认');
  const edits = [
    change(root, 'pending.json', null),
    change(root, 'eslint.config.js', 'export default [];'),
  ];
  assert.throws(
    () =>
      apply(root, edits, () => {
        throw Error('反例未命中');
      }),
    /反例未命中/,
  );
  assert.equal(read(root, 'pending.json'), '等待确认');
  assert.equal(read(root, 'eslint.config.js'), null);
  assert.equal(read(root, '@local/transaction.json'), null);
});

test('旧版规则库改名为 .aipart 后规则保持不变，冲突时停止', async (t) => {
  const root = fixture(t);
  const { project, findRoot } = await import('../lib/project/project.js');
  const { renameDatabase } = await import('../lib/project/storage.js');
  apply(root, init(root, 'openai'));
  fs.renameSync(path.join(root, '.aipart'), path.join(root, '.aipart.sqlite'));
  fs.mkdirSync(path.join(root, 'src'));
  assert.equal(findRoot(path.join(root, 'src')), root);
  assert.equal(renameDatabase(root), true);
  assert.equal(renameDatabase(root), false);
  assert.deepEqual(fs.readdirSync(root).sort(), [
    '.aipart',
    'AGENTS.md',
    'CHANGELOG.md',
    'CLAUDE.md',
    'docs',
    'src',
  ]);
  assert.equal(project(root).defaultAI, 'openai');
  assert.deepEqual(rules(root), []);
  assert.ok(fs.existsSync(path.join(root, 'AGENTS.md')));
  fs.writeFileSync(path.join(root, '.aipart.sqlite'), '');
  assert.throws(() => renameDatabase(root), /同时存在/);
});

test('自动清理旧版留下的空 .aipart 目录，目录里有文件时停止', async (t) => {
  const root = fixture(t);
  const { renameDatabase } = await import('../lib/project/storage.js');
  fs.mkdirSync(path.join(root, '.aipart/local'), { recursive: true });
  fs.mkdirSync(path.join(root, '.aipart/rules'));
  assert.equal(renameDatabase(root), false);
  assert.equal(fs.existsSync(path.join(root, '.aipart')), false);
  apply(root, init(root, 'openai'));
  assert.ok(fs.statSync(path.join(root, '.aipart')).isFile());
  fs.rmSync(path.join(root, '.aipart'));
  fs.mkdirSync(path.join(root, '.aipart/rules'), { recursive: true });
  fs.writeFileSync(path.join(root, '.aipart/rules/reuse.json'), '{}');
  assert.throws(() => renameDatabase(root), /rules\/reuse\.json/);
  assert.ok(fs.existsSync(path.join(root, '.aipart/rules/reuse.json')));
});

test('旧工具停用后可重新选择提供方，已有文档继续生效', async (t) => {
  const root = fixture(t);
  const { project, manifest } = await import('../lib/project/project.js');
  apply(root, init(root, 'openai'));
  const old = project(root);
  apply(root, [
    change(
      root,
      manifest,
      json({
        ...old,
        defaultAI: 'codex',
        initialAI: 'codex',
        agents: ['codex'],
      }),
    ),
    change(root, '@local/settings.json', json({ ai: 'codex' })),
  ]);
  assert.equal(snapshot(root).ai, null);
  apply(root, init(root, 'openai'));
  const state = snapshot(root);
  assert.equal(state.ai, 'openai');
  assert.deepEqual(state.agents, ['openai']);
  assert.deepEqual(state.docs, ['exec-plans']);
  assert.ok(fs.existsSync(path.join(root, 'AGENTS.md')));
});

test('旧规则补上的序号不会因为新增或删除规则而变化', async (t) => {
  const { deleteRule, numberRules } = await import('../lib/project/rules.js');
  const root = fixture(t);
  apply(root, init(root, 'openai'));
  // 模拟旧版数据：四条规则都没有序号。
  const old = ['甲', '乙', '丙', '丁'].map((title) =>
    normalizeRule({ title, content: title, enabled: title !== '乙' }, { root }),
  );
  for (const rule of old) {
    const entry = saveRule(root, rule);
    const raw = JSON.parse(entry.after);
    delete raw.no;
    entry.after = JSON.stringify(raw);
    apply(root, [entry]);
  }
  const before = new Map(rules(root).map((rule) => [rule.id, rule.no]));
  assert.deepEqual([...before.values()].sort(), [1, 2, 3, 4]);
  // 新增一条：旧规则的序号不变，新规则排在后面。
  apply(root, [saveRule(root, normalizeRule({ title: '戊', content: '戊' }, { root }))]);
  for (const rule of rules(root))
    if (before.has(rule.id)) assert.equal(rule.no, before.get(rule.id), rule.title + ' 的序号变了');
  assert.equal(rules(root).find((rule) => rule.title === '戊').no, 5);
  // 删除一条：其余规则序号不变。
  const second = rules(root).find((rule) => rule.title === '乙');
  apply(root, deleteRule(root, second));
  for (const rule of rules(root))
    if (before.has(rule.id)) assert.equal(rule.no, before.get(rule.id), rule.title + ' 的序号变了');
  assert.deepEqual(numberRules([{ no: 3 }, {}, {}]).map((rule) => rule.no), [1, 2, 3]);
});
