import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';

const { receiptFor } = createRequire(import.meta.url)('./fixtures/fake-ai.cjs');

const execute = promisify(execFile);
const cli = fileURLToPath(new URL('../bin/aipart.js', import.meta.url));

for (const provider of ['openai', 'deepseek']) {
  test(provider + ' 通过工具循环完成初始化并保存规则', async (t) => {
    const cwd = fs.mkdtempSync(path.join(os.tmpdir(), 'aipart-provider-'));
    t.after(() => fs.rmSync(cwd, { recursive: true, force: true }));
    const model = provider === 'openai' ? 'gpt-6.2-sol' : 'deepseek-test';
    const requests = [];
    const token = 'fixture-credentials';
    const route =
      provider === 'openai' ? '/v1/responses' : '/v1/chat/completions';
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      const body = chunks.length ? JSON.parse(Buffer.concat(chunks)) : null;
      requests.push({
        route: req.url,
        authorization: req.headers.authorization,
        body,
      });
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/v1/models') {
        res.end(
          JSON.stringify({ data: [{ id: 'gpt-image-test' }, { id: model }] }),
        );
        return;
      }
      if (req.url !== route) {
        res.writeHead(404);
        res.end('{}');
        return;
      }
      const messages = body.input ?? body.messages;
      const prompt = messages.find((item) => item.role === 'user').content;
      const call = {
        name: 'submit',
        arguments: JSON.stringify({ receipt: receiptFor(prompt, cwd) }),
      };
      res.end(
        JSON.stringify(
          provider === 'openai'
            ? {
                output: [
                  { type: 'function_call', call_id: 'submit-1', ...call },
                ],
              }
            : {
                choices: [
                  {
                    message: {
                      role: 'assistant',
                      content: null,
                      tool_calls: [
                        {
                          id: 'submit-1',
                          type: 'function',
                          function: call,
                        },
                      ],
                    },
                  },
                ],
              },
        ),
      );
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    t.after(() => new Promise((resolve) => server.close(resolve)));
    const prefix = provider.toUpperCase();
    const options = {
      cwd,
      env: {
        ...process.env,
        AIPART_HOME: path.join(cwd, 'private'),
        [prefix + '_BASE_URL']:
          'http://127.0.0.1:' + server.address().port + '/v1',
        [prefix + '_API_KEY']: token,
      },
    };
    const init = await execute(
      process.execPath,
      [cli, 'init', '--ai', provider, '--yes', '--full-access'],
      options,
    );
    assert.match(init.stdout, /初始规则/);
    const { stdout } = await execute(
      process.execPath,
      [cli, 'check', '--json'],
      options,
    );
    const status = JSON.parse(stdout);
    assert.equal(status.ai, provider);
    assert.equal(status.rules[0].title, '初始规则');
    assert.equal(status.rules[0].status, 'landed');
    assert.deepEqual(status.issues, []);
    assert.deepEqual(
      requests.map((request) => request.route),
      ['/v1/models', route, route, route],
    );
    const prompts = requests.slice(1).map((request) => {
      const messages = request.body.input ?? request.body.messages;
      return messages.find((item) => item.role === 'user').content;
    });
    assert.match(prompts[0], /^任务：分析项目（第 1\/3 步）/);
    assert.match(prompts[1], /^任务：补全文档/);
    assert.match(prompts[2], /^任务：整理检查和规则/);
    assert.match(prompts[1], /项目档案：.*测试项目/);
    assert.doesNotMatch(prompts[1], /当前规则/);
    assert.ok(
      requests.every((request) => request.authorization === 'Bearer ' + token),
    );
    const task = requests[1].body;
    assert.equal(task.model, model);
    if (provider === 'openai') {
      assert.equal(task.store, false);
      assert.ok(task.tools.some((tool) => tool.name === 'write_file'));
    } else {
      assert.ok(
        task.tools.some((tool) => tool.function.name === 'write_file'),
      );
    }
    assert.ok(
      !fs.readFileSync(path.join(cwd, '.aipart')).includes(token),
    );
  });
}
