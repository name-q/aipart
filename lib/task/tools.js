import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { t, translator } from '../i18n/index.js';
import { buildLineDiff } from './trace.js';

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

// 工具说明交给 AI，按项目语言取。
// withRules：设计新规则这一步多给一个 get_rule，让 AI 按序号查规则详情。
export function toolSpecs(lang, { withRules = false } = {}) {
  const tr = translator(lang);
  const d = (key) => tr('task.tools.specs.' + key);
  const getRule = {
    name: 'get_rule',
    description: d('getRule.description'),
    parameters: {
      type: 'object',
      properties: { id: { type: 'string', description: d('getRule.id') } },
      required: ['id'],
    },
  };
  return [
    ...(withRules ? [getRule] : []),
    {
      name: 'list_files',
      description: d('listFiles.description'),
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: d('listFiles.path') },
        },
      },
    },
    {
      name: 'read_file',
      description: d('readFile.description'),
      parameters: {
        type: 'object',
        properties: { path: { type: 'string', description: d('readFile.path') } },
        required: ['path'],
      },
    },
    {
      name: 'search',
      description: d('search.description'),
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: d('search.query') },
          path: { type: 'string', description: d('search.path') },
        },
        required: ['query'],
      },
    },
    {
      name: 'write_file',
      description: d('writeFile.description'),
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: d('writeFile.path') },
          content: { type: 'string', description: d('writeFile.content') },
        },
        required: ['path', 'content'],
      },
    },
    {
      name: 'run_command',
      description: d('runCommand.description'),
      parameters: {
        type: 'object',
        properties: {
          command: { type: 'string', description: d('runCommand.command') },
        },
        required: ['command'],
      },
    },
    {
      name: 'ask_user',
      description: d('askUser.description'),
      parameters: {
        type: 'object',
        properties: {
          question: {
            type: 'string',
            description: d('askUser.question'),
          },
          context: {
            type: 'string',
            description: d('askUser.context'),
          },
          options: {
            type: 'array',
            description: d('askUser.options'),
            items: {
              type: 'object',
              properties: {
                label: { type: 'string', description: d('askUser.label') },
                description: {
                  type: 'string',
                  description: d('askUser.optionDescription'),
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
      description: d('submit.description'),
      parameters: {
        type: 'object',
        properties: {
          receipt: {
            type: 'object',
            description: d('submit.receipt'),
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
}

function relative(root, value, tr) {
  if (typeof value !== 'string' || !value.trim()) throw Error(tr('task.tools.errors.noPath'));
  if (path.isAbsolute(value)) throw Error(tr('task.tools.errors.absolute'));
  const full = path.resolve(root, value);
  const rel = path.relative(root, full);
  if (rel.startsWith('..') || path.isAbsolute(rel))
    throw Error(tr('task.tools.errors.outside'));
  return {
    full,
    parts: rel ? rel.split(path.sep) : [],
    rel: rel || '.',
  };
}

function inspectPath(root, value, tr, { missing = false } = {}) {
  const { full, parts, rel } = relative(root, value, tr);
  for (const part of parts) {
    if (blockedDirs.has(part.toLowerCase()))
      throw Error(tr('task.tools.errors.blockedDir', { name: part }));
    if (blockedNames.test(part))
      throw Error(tr('task.tools.errors.blockedFile'));
  }
  let cursor = root;
  for (const part of parts) {
    cursor = path.join(cursor, part);
    const info = fs.lstatSync(cursor, { throwIfNoEntry: false });
    if (!info) {
      if (missing) return { full, rel };
      throw Error(tr('task.tools.errors.notFound', { path: rel }));
    }
    if (info.isSymbolicLink()) throw Error(tr('task.tools.errors.symlink'));
  }
  return { full, rel };
}

export function workspaceFile(root, name) {
  try {
    const { full, rel } = inspectPath(root, name, t);
    return fs.statSync(full).isFile() ? rel : null;
  } catch {
    return null;
  }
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

function readText(file, max, tr) {
  const info = fs.statSync(file);
  if (!info.isFile()) throw Error(tr('task.tools.errors.notFile'));
  if (info.size > max)
    throw Error(tr('task.tools.errors.tooLarge', { size: Math.round(max / 1024) }));
  const buffer = fs.readFileSync(file);
  if (buffer.includes(0)) throw Error(tr('task.tools.errors.binary'));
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
  lang,
  ruleDetails,
}) {
  const args = call.args ?? {};
  // 工具结果交给 AI，用项目语言。
  const tr = translator(lang);
  const e = (key, params) => tr('task.tools.errors.' + key, params);
  const r = (key, params) => tr('task.tools.results.' + key, params);
  try {
    if (readOnly && call.name === 'write_file')
      return { content: r('readOnly') };
    if (call.name === 'list_files') {
      const { full, rel } = inspectPath(root, args.path ?? '.', tr);
      const entries = fs
        .readdirSync(full, { withFileTypes: true })
        .filter((item) => visible(item.name) && !item.isSymbolicLink())
        .slice(0, limits.list)
        .map((item) =>
          item.isDirectory() ? item.name + '/' : item.name,
        );
      onEvent?.({ type: 'tool', name: call.name, path: rel });
      return { content: entries.join('\n') || r('emptyDir') };
    }
    if (call.name === 'read_file') {
      const { full, rel } = inspectPath(root, args.path, tr);
      const content = readText(full, limits.read, tr);
      onEvent?.({ type: 'tool', name: call.name, path: rel });
      permissions.readFiles?.set(rel, content);
      return { content };
    }
    if (call.name === 'search') {
      if (typeof args.query !== 'string' || !args.query.trim())
        throw Error(e('noQuery'));
      const { full, rel } = inspectPath(root, args.path ?? '.', tr);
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
          text = readText(file, limits.searchFile, tr);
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
        content: hits.join('\n') || r('noHits', { query: args.query }),
      };
    }
    if (call.name === 'write_file') {
      const { full, rel } = inspectPath(root, args.path, tr, { missing: true });
      if (permissions.readFiles) onEvent?.({ type: 'writePending', path: rel });
      if (typeof args.content !== 'string') throw Error(e('noContent'));
      if (Buffer.byteLength(args.content) > limits.write)
        throw Error(e('contentTooLarge'));
      const before = fs.existsSync(full) ? readText(full, limits.write, tr) : null;
      if (permissions.readFiles && permissions.readFiles.get(rel) !== before)
        return { content: tr('task.repair.reread') };
      if (before === args.content) {
        if (permissions.readFiles) onEvent?.({ type: 'writeUnchanged', path: rel });
        return { content: r('unchanged', { path: rel }) };
      }
      if (!permissions.allowAll) {
        const answer = await confirm?.({
          type: 'write',
          path: rel,
          before,
          after: args.content,
        });
        if (answer === 'always') permissions.allowAll = true;
        else if (!answer) {
          if (permissions.readFiles) onEvent?.({ type: 'writeRefused', path: rel });
          return { content: r('refused') };
        }
      }
      if (permissions.readFiles) {
        // 确认期间文件可能被替换；也不能通过硬链接修改工作区外的文件。
        inspectPath(root, rel, tr);
        if (fs.statSync(full).nlink !== 1 || readText(full, limits.write, tr) !== before)
          return { content: tr('task.repair.reread') };
        permissions.readFiles.delete(rel);
      }
      fs.mkdirSync(path.dirname(full), { recursive: true });
      fs.writeFileSync(full, args.content);
      onEvent?.({ type: 'write', path: rel, diff: buildLineDiff(rel, before, args.content) });
      return { content: r('written', { path: rel }) };
    }
    if (call.name === 'run_command') {
      if (typeof args.command !== 'string' || !args.command.trim())
        throw Error(e('noCommand'));
      if (!permissions.allowAll) {
        const answer = await confirm?.({
          type: 'command',
          command: args.command,
        });
        if (answer === 'always') permissions.allowAll = true;
        else if (!answer) return { content: r('refused') };
      }
      onEvent?.({ type: 'command', command: args.command });
      // 异步执行：命令跑着的时候界面还能刷新，显示已经跑了多久。
      const id = call.id ?? args.command;
      onEvent?.({ type: 'running', id, name: 'run_command', path: args.command });
      const result = await new Promise((resolve) => {
        const child = spawn(args.command, {
          cwd: root,
          shell: true,
          env: commandEnv(),
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let output = '';
        const take = (chunk) => {
          if (output.length < limits.output * 4) output += chunk;
        };
        child.stdout.on('data', take);
        child.stderr.on('data', take);
        const timer = setTimeout(() => child.kill('SIGKILL'), limits.commandTimeout);
        child.on('error', (error) => {
          clearTimeout(timer);
          resolve({ error, output });
        });
        child.on('close', (code, signal) => {
          clearTimeout(timer);
          resolve({ status: code, signal, output });
        });
      });
      onEvent?.({ type: 'finished', id });
      const output = String(result.output).trim().slice(0, limits.output);
      if (result.error)
        return { content: r('commandFailed', { message: result.error.message }) };
      if (result.signal === 'SIGKILL')
        return { content: r('commandFailed', { message: 'timeout' }) + '\n' + output };
      return {
        content:
          r('exitCode', { code: result.status }) +
          '\n' +
          (output || r('noOutput')),
      };
    }
    if (call.name === 'ask_user') {
      const clean = (value, max) =>
        typeof value === 'string'
          ? value.replace(/\s+/g, ' ').trim().slice(0, max)
          : '';
      const question = clean(args.question, 300);
      if (!question) throw Error(e('noQuestion'));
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
      if (!askUser) return { content: r('undecided') };
      const answer = clean(
        await askUser({ question, context, options }),
        1000,
      );
      return { content: answer ? r('answer', { answer }) : r('undecided') };
    }
    if (call.name === 'get_rule' && ruleDetails) {
      const rule = ruleDetails.find((item) => item.id === args.id);
      onEvent?.({ type: 'tool', name: call.name, path: rule?.title ?? String(args.id ?? '') });
      return { content: rule ? JSON.stringify(rule) : e('noRule', { id: String(args.id ?? '') }) };
    }
    if (call.name === 'submit') {
      const receipt = args.receipt;
      if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt))
        throw Error(e('receiptNotObject'));
      onEvent?.({ type: 'submit' });
      return { content: r('submitted'), receipt };
    }
    return { content: r('unknownTool', { name: call.name }) };
  } catch (error) {
    if (error.name === 'ExitPromptError' || error.name === 'AbortPromptError')
      throw error;
    return { content: r('failed', { message: error.message }) };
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
  lang,
  ruleDetails,
  workspaceOnly = false,
}) {
  if (!Array.isArray(turns) || !turns.length) throw Error(t('task.session.noTurns'));
  const tr = translator(lang);
  const tools = toolSpecs(lang, { withRules: Boolean(ruleDetails) }).filter(({ name }) =>
    !workspaceOnly || ['list_files', 'read_file', 'search', 'submit'].includes(name) || (!readOnly && name === 'write_file'),
  );
  const permissions = { allowAll: access === 'full' };
  if (workspaceOnly) {
    permissions.readFiles = new Map();
    const receipt = tools.find((tool) => tool.name === 'submit').parameters.properties.receipt;
    receipt.required = ['summary', 'unfinished'];
    receipt.properties = {
      summary: { type: 'string' }, unfinished: { type: 'array', items: { type: 'string' } },
    };
  }
  let reminders = 0;
  let rejected = 0;
  let malformed = 0;
  for (let round = 0; round < maxRounds; round++) {
    const reply = await ask({ name, model, turns, tools });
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
        content: tr('task.tools.results.keepGoing'),
      });
      continue;
    }
    for (const call of reply.calls) {
      if (workspaceOnly && !tools.some((tool) => tool.name === call.name)) {
        turns.push({ role: 'tool', id: call.id, name: call.name, content: tr('task.tools.results.unknownTool', { name: call.name }) });
        continue;
      }
      // 模型偶尔给出无法解析的参数，退回让它重发这一次调用，连续出错太多才中断。
      if (call.args?.[Symbol.for('aipart.badArguments')]) {
        if (++malformed > 5) throw Error(t('task.session.badToolArgs'));
        onEvent?.({ type: 'retry', reason: tr('task.tools.errors.badArgs') });
        turns.push({ role: 'tool', id: call.id, name: call.name, content: tr('task.tools.errors.badArgs') });
        continue;
      }
      const result = await executeTool({
        root,
        call,
        confirm,
        askUser,
        permissions,
        readOnly,
        onEvent,
        lang,
        ruleDetails,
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
          if (++rejected > 3)
            throw Error(t('task.session.badReceipt', { reason: error.message }));
          onEvent?.({ type: 'retry', reason: error.message });
          turns[turns.length - 1].content = tr('task.tools.results.rejected', {
            message: error.message,
          });
        }
      }
    }
  }
  throw Object.assign(Error(t('task.session.incomplete')), {
    code: 'TASK_INCOMPLETE',
  });
}
