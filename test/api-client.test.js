import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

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
    const receipt = {
      rules: [
        {
          title: '数据处理',
          content: '统一入口',
          decisions: '复用公共方法',
          stages: { code: 'warn' },
          landed: { summary: '项目已有规则', files: ['AGENTS.md'], verify: '' },
          status: 'landed',
        },
      ],
      archive: { commit: '', files: [], summary: '测试项目' },
      files: ['AGENTS.md'],
      unfinished: [],
    };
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
      const call = {
        name: 'submit',
        arguments: JSON.stringify({ receipt }),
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
      [cli, 'init', '--ai', provider, '--yes'],
      options,
    );
    assert.match(init.stdout, /数据处理/);
    const { stdout } = await execute(
      process.execPath,
      [cli, 'check', '--json'],
      options,
    );
    const status = JSON.parse(stdout);
    assert.equal(status.ai, provider);
    assert.equal(status.rules[0].title, '数据处理');
    assert.equal(status.rules[0].status, 'landed');
    assert.deepEqual(
      requests.map((request) => request.route),
      ['/v1/models', route],
    );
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
