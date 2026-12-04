// 测试用的假 AI：读出任务说明里的步骤，返回这一步应有的回执。
const fs = require('node:fs');
const path = require('node:path');

function field(prompt, label) {
  const line = prompt.split('\n').find((item) => item.startsWith(label));
  return line ? line.slice(label.length).trim() : '';
}

function kind(prompt) {
  const task = field(prompt, '任务：');
  if (task.startsWith('分析项目')) return 'analyze';
  if (task.startsWith('复核基础文件的改动')) return 'review';
  if (task.startsWith('补全文档')) return 'docs';
  if (task.startsWith('整理检查和规则')) return 'checks';
  if (task.startsWith('设计新规则')) return 'plan';
  if (task.startsWith('落实规则')) return 'land';
  return 'unknown';
}

const landed = (title, extra = {}) => ({
  title,
  content: title,
  stages: { code: 'warn' },
  landed: { summary: '测试', files: ['AGENTS.md'], verify: 'echo ok' },
  status: 'landed',
  ...extra,
});

function receiptFor(prompt, root) {
  const step = kind(prompt);
  if (step === 'analyze')
    return {
      archive: {
        // 基础文件必须是存在的具体文件；测试项目没有依赖清单时用 aipart 建好的 CLAUDE.md 代替。
        files: fs.existsSync(path.join(root, 'package.json'))
          ? ['package.json']
          : ['CLAUDE.md'],
        summary: '测试项目',
      },
    };
  // 依赖清单里出现 "lint" 视为检查方案变了，其他改动不影响。
  if (step === 'review') {
    const file = path.join(root, 'package.json');
    const drift = fs.existsSync(file) && fs.readFileSync(file, 'utf8').includes('lint');
    return { verdict: drift ? 'drift' : 'same', reason: drift ? '新增了 lint 脚本' : '只改了版本号' };
  }
  if (step === 'docs') {
    for (const name of ['AGENTS.md', 'docs/DEVELOPMENT.md']) {
      const file = path.join(root, name);
      if (fs.existsSync(file))
        fs.writeFileSync(
          file,
          fs
            .readFileSync(file, 'utf8')
            .replaceAll('待补充', '已补充')
            .replaceAll('<项目名>', '测试项目'),
        );
    }
    return { files: ['AGENTS.md', 'docs/DEVELOPMENT.md'] };
  }
  if (step === 'checks') return { rules: [landed('初始规则')] };
  if (step === 'plan') {
    const title = field(prompt, '用户的约定：') || '新规则';
    // 约定里写「同上 #N」时，模拟 AI 判断为和第 N 条规则重复；「改 #N」「例外 #N」同理。
    const ref = title.match(/(同上|改|例外) #(\d+)/);
    const type = ref ? { 同上: 'same', 改: 'update', 例外: 'conflict' }[ref[1]] : 'new';
    // 「#N」指摘要里的第 N 条，回执里用它的 id。
    const summaries = JSON.parse(field(prompt, '现有规则（摘要）：') || '[]');
    const id = ref ? summaries[Number(ref[2]) - 1]?.id : undefined;
    return {
      match: ref ? { type, id, reason: '相关规则' } : { type: 'new' },
      rules: [
        {
          title,
          content: title,
          stages: { code: 'error', commit: 'warn' },
          notes: { code: '独立配置文件', commit: '提交钩子', ci: '没有流水线' },
        },
      ],
    };
  }
  if (step === 'land') {
    const target = JSON.parse(field(prompt, '目标规则：'));
    return {
      rules: [{ ...target, enabled: true, stages: { code: 'error' }, status: 'landed' }],
    };
  }
  return {};
}

module.exports = { kind, field, receiptFor };
