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
      files: ['CLAUDE.md'],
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
  assert.match(read(root, 'AGENTS.md'), /## 开发流程/);
  assert.match(read(root, 'AGENTS.md'), /docs\/exec-plans\/active\//);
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
  // 模拟写到一半中断：恢复记录留在个人目录里。写完正常结束时个人目录可能已经被删掉，先建好。
  const journal = target(root, '@local/transaction.json');
  fs.mkdirSync(path.dirname(journal), { recursive: true });
  fs.writeFileSync(journal, json([{ name: 'one.txt', before: '原文', after: 'B' }]));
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

test('序号按创建顺序连续编号，删除后后面的往前补，不写进规则记录', async (t) => {
  const { deleteRule } = await import('../lib/project/rules.js');
  const root = fixture(t);
  apply(root, init(root, 'openai'));
  for (const title of ['甲', '乙', '丙', '丁'])
    apply(root, [saveRule(root, normalizeRule({ title, content: title }, { root }))]);
  assert.deepEqual(rules(root).map((rule) => [rule.no, rule.title]), [[1, '甲'], [2, '乙'], [3, '丙'], [4, '丁']]);
  const second = rules(root).find((rule) => rule.title === '乙');
  apply(root, deleteRule(root, second));
  assert.deepEqual(rules(root).map((rule) => [rule.no, rule.title]), [[1, '甲'], [2, '丙'], [3, '丁']]);
  // 改动一条规则不影响它的位置。
  const first = rules(root)[0];
  apply(root, [saveRule(root, { ...first, content: '甲改' }, first)]);
  assert.equal(rules(root)[0].title, '甲');
  assert.ok(!/"no"/.test(read(root, '@data/rules/' + first.id)), '序号不保存');
});

test('写入后个人目录空了就删掉，有内容时保留', (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-'));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-home-'));
  const previous = process.env.AIPART_HOME;
  process.env.AIPART_HOME = home;
  t.after(() => {
    if (previous === undefined) delete process.env.AIPART_HOME;
    else process.env.AIPART_HOME = previous;
    fs.rmSync(root, { recursive: true, force: true });
    fs.rmSync(home, { recursive: true, force: true });
  });
  const dir = target(root, '@local/x').replace(/[\\/]x$/, '');
  // 只改项目里的文件：写完后个人目录里只剩空目录，应该被删掉。
  apply(root, [change(root, 'note.txt', 'a')]);
  assert.equal(fs.existsSync(dir), false);
  // 写了个人文件：目录保留。
  apply(root, [change(root, '@local/settings.json', '{}')]);
  assert.ok(fs.existsSync(path.join(dir, 'settings.json')));
  // 删掉最后一个个人文件：目录跟着删掉。
  apply(root, [change(root, '@local/settings.json', null)]);
  assert.equal(fs.existsSync(dir), false);
});
