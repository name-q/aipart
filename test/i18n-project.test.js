import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { apply, read } from '../lib/project/files.js';
import { init, projectLanguage } from '../lib/project/project.js';
import { placeholderFiles } from '../lib/project/docs.js';
import { phaseLabel, phasePrompt, systemPrompt } from '../lib/task/task.js';
import { setLocale } from '../lib/i18n/index.js';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return root;
}

test('英文界面下创建的项目写英文骨架，占位标记也能认出来', (t) => {
  const root = fixture(t);
  setLocale('en');
  try {
    apply(root, init(root, 'claude'));
  } finally {
    setLocale('zh');
  }
  assert.equal(projectLanguage(root), 'en');
  const agents = read(root, 'AGENTS.md');
  assert.match(agents, /^# <Project name>\n/);
  assert.match(agents, /## Development flow/);
  assert.match(agents, /docs\/exec-plans\/active\//);
  assert.doesNotMatch(agents, /\p{Script=Han}/u);
  const guide = read(root, 'docs/DEVELOPMENT.md');
  assert.match(guide, /^# Development guide\n/);
  assert.match(guide, /## Team rules/);
  assert.doesNotMatch(guide, /\p{Script=Han}/u);
  assert.equal(read(root, 'CLAUDE.md'), '@AGENTS.md\n');
  assert.deepEqual(placeholderFiles(root), ['AGENTS.md', 'docs/DEVELOPMENT.md']);
});

test('中文项目在英文界面下仍用中文任务说明，界面步骤名用英文', (t) => {
  const root = fixture(t);
  apply(root, init(root, 'claude'));
  setLocale('en');
  try {
    const lang = projectLanguage(root);
    assert.equal(lang, 'zh');
    const prompt = phasePrompt({
      phase: { kind: 'analyze' },
      index: 0,
      total: 1,
      receiptPath: '/tmp/r.json',
      lang,
    });
    assert.match(prompt, /^任务：分析项目（第 1\/1 步）/);
    assert.match(prompt, /完成后把回执写入：\/tmp\/r\.json$/);
    assert.match(systemPrompt(lang), /不要写进 package\.json/);
    assert.equal(phaseLabel({ kind: 'analyze' }), 'Analyze project');
  } finally {
    setLocale('zh');
  }
});

test('停用的规则交给 AI 时不带原来的级别', async () => {
  const { phasePrompt } = await import('../lib/task/task.js');
  const rule = {
    id: 'r1', title: '代码遵循 ESLint 规则', content: 'x', exceptions: '', decisions: '',
    scope: '.', enabled: false, stages: { code: 'warn' }, status: 'pending', landed: null,
  };
  const prompt = phasePrompt({
    phase: { key: 'land:r1', kind: 'land', rule }, index: 0, total: 1, rules: [rule],
    receiptPath: '/tmp/r.json', lang: 'zh',
  });
  const target = JSON.parse(prompt.match(/目标规则：(\{.*\})/)[1]);
  assert.equal(target.enabled, false);
  assert.deepEqual(target.stages, {});
  assert.match(prompt, /这条规则已停用/);
  assert.equal(rule.stages.code, 'warn', '保存的级别不变，重新启用时恢复');
});

test('落实规则的步骤按这次的改动命名，任务说明仍写落实规则', async () => {
  const { phaseLabel, phasePrompt } = await import('../lib/task/task.js');
  const rule = { id: 'r1', title: 'base64 图片不写进代码', enabled: false, stages: {}, status: 'pending' };
  const phase = { key: 'land:r1', kind: 'land', rule };
  assert.equal(phaseLabel(phase, 'zh'), '停用规则：base64 图片不写进代码');
  assert.equal(phaseLabel({ ...phase, action: 'enable', rule: { ...rule, enabled: true } }, 'zh'), '启用规则：base64 图片不写进代码');
  assert.equal(phaseLabel({ ...phase, action: 'adjust', rule: { ...rule, enabled: true } }, 'zh'), '调整规则：base64 图片不写进代码');
  const prompt = phasePrompt({ phase, index: 0, total: 1, rules: [rule], receiptPath: '/tmp/r.json', lang: 'zh' });
  assert.match(prompt, /^任务：落实规则：base64/);
});

