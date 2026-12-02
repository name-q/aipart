import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const blockedDirs = new Set(['.git', '.aipart', 'node_modules']);
const blockedNames =
  /^(?:\.env(?:\..*)?|\.npmrc|\.netrc|\.git-credentials|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|credentials\.json|.*\.pem|.*\.key)$/i;
const limits = {
  read: 256 * 1024,
  write: 2 * 1024 * 1024,
  list: 300,
  searchHits: 100,
  searchFile: 512 * 1024,
  searchFiles: 5000,
  output: 20000,
  commandTimeout: 600000,
};

export const toolSpecs = [
  {
    name: 'list_files',
    description: '列出项目内一个目录的直接子项。跳过 .git、.aipart 和 node_modules。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '项目内的相对目录，默认根目录' },
      },
    },
  },
  {
    name: 'read_file',
    description: '读取项目内的文本文件。单个文件不超过 256KB。',
    parameters: {
      type: 'object',
      properties: { path: { type: 'string', description: '项目内的相对路径' } },
      required: ['path'],
    },
  },
  {
    name: 'search',
    description:
      '在项目内搜索文本，返回命中的文件、行号和那一行内容。跳过 .git、.aipart 和 node_modules。',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '要查找的文本，区分大小写' },
        path: { type: 'string', description: '搜索范围，默认项目根目录' },
      },
      required: ['query'],
    },
  },
  {
    name: 'write_file',
    description: '写入项目内的文件，内容会完整替换原文件。执行前需要用户确认。',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: '项目内的相对路径' },
        content: { type: 'string', description: '完整的文件内容' },
      },
      required: ['path', 'content'],
    },
  },
  {
    name: 'run_command',
    description:
      '在项目根目录执行一条命令，例如安装依赖或运行项目已有的检查。执行前需要用户确认。',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: '要执行的命令' },
      },
      required: ['command'],
    },
  },
  {
    name: 'ask_user',
    description:
      '向用户提一个会改变实现的问题，并给出 2 到 4 个可选答案，把你推荐的放在第一个。用户也可以自己输入。没有回答时自行选择稳妥的做法，把假设写进规则的决定。',
    parameters: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: '一句话的问题，不超过 80 字',
        },
        context: {
          type: 'string',
          description: '帮助用户判断的背景，可以省略',
        },
        options: {
          type: 'array',
          description: '可选答案，2 到 4 个',
          items: {
            type: 'object',
            properties: {
              label: { type: 'string', description: '简短的答案' },
              description: {
                type: 'string',
                description: '选了之后会怎样',
              },
            },
            required: ['label'],
          },
        },
      },
      required: ['question', 'options'],
    },
  },
  {
    name: 'submit',
    description: '提交本次任务的回执并结束任务。格式见任务说明。',
    parameters: {
      type: 'object',
      properties: {
        receipt: {
          type: 'object',
          description: '任务回执',
          properties: {
            rules: { type: 'array', items: { type: 'object' } },
            archive: { type: 'object' },
            files: { type: 'array', items: { type: 'string' } },
            unfinished: { type: 'array', items: { type: 'string' } },
          },
        },
      },
      required: ['receipt'],
    },
  },
];

function relative(root, value) {
  if (typeof value !== 'string' || !value.trim()) throw Error('缺少路径');
  if (path.isAbsolute(value)) throw Error('请使用项目内的相对路径');
  const full = path.resolve(root, value);
  const rel = path.relative(root, full);
  if (rel.startsWith('..') || path.isAbsolute(rel))
    throw Error('路径超出项目范围');
  return {
    full,
    parts: rel ? rel.split(path.sep) : [],
    rel: rel || '.',
  };
}

function inspectPath(root, value, { missing = false } = {}) {
  const { full, parts, rel } = relative(root, value);
  for (const part of parts) {
    if (blockedDirs.has(part)) throw Error('不能访问 ' + part);
    if (blockedNames.test(part))
      throw Error('不能访问凭据或环境变量文件');
  }
  let cursor = root;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    const info = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!info) {
      if (missing) return { full, rel };
      throw Error('文件不存在：' + rel);
    }
    if (info.isSymbolicLink()) throw Error('不能访问符号链接');
  }
  return { full, rel };
}

const visible = (name) =>
  !blockedDirs.has(name) && !blockedNames.test(name);

const secretEnv =
  /^(?:OPENAI|DEEPSEEK|ANTHROPIC|CLAUDE_CODE)_|(?:API_KEY|TOKEN|SECRET|PASSWORD)$/i;

function commandEnv() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([key]) => !secretEnv.test(key)),
  );
}

const undecided =
  '用户无法回答。请选择稳妥的做法，把假设写进规则的决定，然后继续。';

function readText(file, max) {
  const info = fs.statSync(file);
  if (!info.isFile()) throw Error('不是普通文件');
  if (info.size > max)
    throw Error('文件超过 ' + Math.round(max / 1024) + 'KB');
  const buffer = fs.readFileSync(file);
  if (buffer.includes(0)) throw Error('这是二进制文件');
  return buffer.toString('utf8');
}

function walk(root, start, visit) {
  const queue = [start];
  let seen = 0;
  while (queue.length) {
    const dir = queue.shift();
    for (const item of fs.readdirSync(dir, { withFileTypes: true })) {
      if (blockedDirs.has(item.name) || blockedNames.test(item.name)) continue;
      const full = path.join(dir, item.name);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) queue.push(full);
      else if (item.isFile()) {
        if (++seen > limits.searchFiles) return;
        if (visit(full) === false) return;
      }
    }
  }
}

export async function executeTool({
  root,
  call,
  confirm,
  askUser,
  permissions = { allowAll: false },
  readOnly = false,
  onEvent,
}) {
  const args = call.args ?? {};
  try {
    if (readOnly && call.name === 'write_file')
      return { content: '这一步只读，不能写文件。把方案写进回执，下一步再动手。' };
    if (call.name === 'list_files') {
      const { full, rel } = inspectPath(root, args.path ?? '.');
      const entries = fs
        .readdirSync(full, { withFileTypes: true })
        .filter((item) => visible(item.name) && !item.isSymbolicLink())
        .slice(0, limits.list)
        .map((item) =>
          item.isDirectory() ? item.name + '/' : item.name,
        );
      onEvent?.({ type: 'tool', name: call.name, path: rel });
      return { content: entries.join('\n') || '（空目录）' };
    }
    if (call.name === 'read_file') {
      const { full, rel } = inspectPath(root, args.path);
      onEvent?.({ type: 'tool', name: call.name, path: rel });
      return { content: readText(full, limits.read) };
    }
    if (call.name === 'search') {
      if (typeof args.query !== 'string' || !args.query.trim())
        throw Error('缺少要查找的文本');
      const { full, rel } = inspectPath(root, args.path ?? '.');
      const hits = [];
      walk(root, full, (file) => {
        if (hits.length >= limits.searchHits) return false;
        let info;
        try {
          info = fs.statSync(file);
        } catch {
          return;
        }
        if (info.size > limits.searchFile) return;
        let text;
        try {
          text = readText(file, limits.searchFile);
        } catch {
          return;
        }
        text.split('\n').forEach((line, index) => {
          if (hits.length >= limits.searchHits) return;
          if (line.includes(args.query))
            hits.push(
              path.relative(root, file) +
                ':' +
                (index + 1) +
                ': ' +
                line.trim().slice(0, 200),
            );
        });
      });
      onEvent?.({
        type: 'tool',
        name: call.name,
        path: rel,
        query: args.query,
      });
      return {
        content: hits.join('\n') || '没有找到「' + args.query + '」',
      };
    }
    if (call.name === 'write_file') {
      const { full, rel } = inspectPath(root, args.path, { missing: true });
      if (typeof args.content !== 'string') throw Error('缺少文件内容');
      if (Buffer.byteLength(args.content) > limits.write)
        throw Error('内容超过 2MB');
      const before = fs.existsSync(full) ? readText(full, limits.write) : null;
      if (before === args.content)
        return { content: '文件内容没有变化：' + rel };
      if (!permissions.allowAll) {
        const answer = await confirm?.({
          type: 'write',
          path: rel,
          before,
          after: args.content,
        });
        if (answer === 'always') permissions.allowAll = true;
        else if (!answer) return { content: '用户拒绝了这个操作。' };
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, args.content);
      onEvent?.({ type: 'write', path: rel });
      return { content: '已写入 ' + rel };
    }
    if (call.name === 'run_command') {
      if (typeof args.command !== 'string' || !args.command.trim())
        throw Error('缺少要执行的命令');
      if (!permissions.allowAll) {
        const answer = await confirm?.({
          type: 'command',
          command: args.command,
        });
        if (answer === 'always') permissions.allowAll = true;
        else if (!answer) return { content: '用户拒绝了这个操作。' };
      }
      onEvent?.({ type: 'command', command: args.command });
      const result = spawnSync(args.command, {
        cwd: root,
        shell: true,
        encoding: 'utf8',
        timeout: limits.commandTimeout,
        maxBuffer: 8 * 1024 * 1024,
        env: commandEnv(),
      });
      const output = [result.stdout, result.stderr]
        .filter(Boolean)
        .join('\n')
        .trim()
        .slice(0, limits.output);
      if (result.error)
        return { content: '命令未完成：' + result.error.message };
      return {
        content:
          '退出码 ' +
          result.status +
          (output ? '\n' + output : '\n（没有输出）'),
      };
    }
    if (call.name === 'ask_user') {
      const clean = (value, max) =>
        typeof value === 'string'
          ? value.replace(/\s+/g, ' ').trim().slice(0, max)
          : '';
      const question = clean(args.question, 300);
      if (!question) throw Error('缺少要确认的问题');
      const options = (Array.isArray(args.options) ? args.options : [])
        .map((item) =>
          typeof item === 'string'
            ? { label: clean(item, 60), description: '' }
            : {
                label: clean(item?.label, 60),
                description: clean(item?.description, 160),
              },
        )
        .filter((item) => item.label)
        .slice(0, 6);
      const context = clean(args.context, 600);
      if (!askUser) return { content: undecided };
      const answer = clean(
        await askUser({ question, context, options }),
        1000,
      );
      return { content: answer ? '用户回答：' + answer : undecided };
    }
    if (call.name === 'submit') {
      const receipt = args.receipt;
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt))
        throw Error('回执必须是一个对象');
      onEvent?.({ type: 'submit' });
      return { content: '已提交回执。', receipt };
    }
    return { content: '没有这个工具：' + call.name };
  } catch (error) {
    if (error.name === 'ExitPromptError' || error.name === 'AbortPromptError')
      throw error;
    return { content: '执行失败：' + error.message };
  }
}

export async function runToolTask({
  root,
  name,
  model,
  turns,
  ask,
  confirm,
  askUser,
  access = 'confirm',
  maxRounds = 60,
  validate,
  readOnly = false,
  onEvent,
}) {
  if (!Array.isArray(turns) || !turns.length) throw Error('缺少任务说明');
  const permissions = { allowAll: access === 'full' };
  let reminders = 0;
  let rejected = 0;
  for (let round = 0; round < maxRounds; round++) {
    const reply = await ask({ name, model, turns, tools: toolSpecs });
    model = reply.model ?? model;
    if (reply.text) onEvent?.({ type: 'text', text: reply.text });
    turns.push({
      role: 'assistant',
      content: reply.text ?? '',
      calls: reply.calls ?? [],
    });
    if (!reply.calls?.length) {
      if (++reminders > 2) return { model, receipt: null };
      turns.push({
        role: 'user',
        content:
          '任务还没有结束。请继续使用工具完成，最后调用 submit 提交回执。',
      });
      continue;
    }
    for (const call of reply.calls) {
      const result = await executeTool({
        root,
        call,
        confirm,
        askUser,
        permissions,
        readOnly,
        onEvent,
      });
      turns.push({
        role: 'tool',
        id: call.id,
        name: call.name,
        content: result.content,
      });
      if (result.receipt) {
        try {
          const parsed = validate ? validate(result.receipt) : result.receipt;
          return { model, receipt: result.receipt, parsed };
        } catch (error) {
          if (++rejected > 3) throw Error('回执格式不正确：' + error.message);
          onEvent?.({ type: 'retry', reason: error.message });
          turns[turns.length - 1].content =
            '回执没有通过校验：' +
            error.message +
            '。请按任务说明的格式修正后重新调用 submit。';
        }
      }
    }
  }
  throw Object.assign(Error('AI 还没有完成任务，下次可以接着做。'), {
    code: 'TASK_INCOMPLETE',
  });
}
