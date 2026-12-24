import assert from 'node:assert/strict';
import test from 'node:test';
import { clearApiCredential, useApiKey } from '../lib/ai/api-client.js';
import { createConnect } from '../lib/cli/connect.js';
import { currentShell, useShell } from '../lib/ui/index.js';

function prepare(t, choices) {
  const shell = currentShell();
  t.after(() => {
    useShell(shell);
    clearApiCredential('deepseek');
  });
  useApiKey('deepseek', 'old');
  const choose = (_, options) => {
    const next = choices.shift();
    assert.ok(options.some((item) => item.value === next));
    return next;
  };
  useShell({ choose, search: choose, progress: (_, run) => run(), secret: () => 'new' });
  const credentials = { restore() {}, changed() {}, verified() {}, run: (_, run) => run() };
  const { prepareAI } = createConnect({
    root: process.cwd(), values: { model: 'saved' }, credentials, sessionModels: new Map(),
  });
  return () => prepareAI('deepseek', { verify: true });
}

test('保存的模型连接有效时直接复用', async (t) => {
  const start = prepare(t, []);
  t.mock.method(globalThis, 'fetch', async () => Response.json({ data: [{ id: 'saved' }] }));
  assert.deepEqual(await start(), { ai: 'deepseek', model: 'saved' });
});

test('凭据失效后重新接入，验证成功才选模型', async (t) => {
  const start = prepare(t, ['login', 'model=available']);
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (_, { headers }) => {
    calls.push(headers.Authorization);
    return headers.Authorization === 'Bearer new'
      ? Response.json({ data: [{ id: 'available' }] })
      : Response.json({}, { status: 401 });
  });
  assert.deepEqual(await start(), { ai: 'deepseek', model: 'available' });
  assert.deepEqual(calls, ['Bearer old', 'Bearer new']);
});

test('连接失败后返回不启动任务', async (t) => {
  const start = prepare(t, ['back']);
  t.mock.method(globalThis, 'fetch', async () => Response.json({}, { status: 403 }));
  assert.equal(await start(), null);
});
