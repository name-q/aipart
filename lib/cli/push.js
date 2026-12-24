// CLI 新入口：
// - aipart push rule [no|id] [--scaffold <keyword>] [--projects a,b] [--url <platform>] [--token <pat>]
// - aipart push scaffold --repo <gitlab-url> [--name <slug>] [--projects a,b] [--url <platform>] [--token <pat>]
// - aipart bridge [--port 47821]
import fs from 'node:fs';
import path from 'node:path';
import { buildRuleBundle, buildScaffoldBundle, executeScaffoldSteps } from '../platform/bundle.js';
import { listenBridge, loadBundledPlatformUrl, readBridgeBinding } from '../platform/bridge.js';

function resolveEndpoint(values) {
  const binding = readBridgeBinding();
  const base =
    values.url ||
    binding?.platform_url ||
    loadBundledPlatformUrl() ||
    'http://127.0.0.1:8080';
  return {
    baseUrl: base.replace(/\/+$/, ''),
    token: values.token || binding?.api_token || process.env.AIPART_PLATFORM_TOKEN || '',
  };
}

function splitList(raw) {
  return String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

async function postBundle(endpoint, bundle) {
  const headers = { 'content-type': 'application/json' };
  if (endpoint.token) headers.authorization = `Bearer ${endpoint.token}`;
  const res = await fetch(`${endpoint.baseUrl}/api/v1/packs/push`, {
    method: 'POST',
    headers,
    body: JSON.stringify(bundle),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Error(body?.error?.message || body?.message || `推送失败（HTTP ${res.status}）`);
  }
  return body?.data ?? body;
}

export function createPush({ root, values }) {
  return async function run(sub, args) {
    const endpoint = resolveEndpoint(values);
    const projects = splitList(values.projects);
    if (sub === 'rule') {
      const bundle = buildRuleBundle(root, args[0], {
        scaffoldKeyword: values.scaffold ?? '',
        projects,
        version: values.revision || '1.0.0',
      });
      if (values['dry-run']) {
        console.log(JSON.stringify(bundle, null, 2));
        return bundle;
      }
      const result = await postBundle(endpoint, bundle);
      console.log(values.json ? JSON.stringify(result, null, 2) : `已推送经验规则「${bundle.name}」至 ${endpoint.baseUrl}`);
      return result;
    }
    if (sub === 'scaffold') {
      const bundle = buildScaffoldBundle(root, {
        repoUrl: values.repo || args[0],
        slug: values.name,
        name: values.name,
        projects,
        configPath: values.config,
      });
      if (values['dry-run']) {
        console.log(JSON.stringify(bundle, null, 2));
        return bundle;
      }
      const result = await postBundle(endpoint, bundle);
      console.log(values.json ? JSON.stringify(result, null, 2) : `已推送脚手架「${bundle.name}」至 ${endpoint.baseUrl}`);
      return result;
    }
    throw Error('用法：aipart push <rule [序号|ID] | scaffold --repo <GitLab地址>> [--scaffold 关键词] [--projects a,b]');
  };
}

export async function runBridgeCommand({ root, values }) {
  const { port, url } = await listenBridge({
    port: values.port,
    workspace: root,
    onPair: (info) => console.log(`已关联 Platform：${info.platform_url}`),
  });
  console.log(`aipart 本机桥接已启动：${url}（工作区：${root}，端口 ${port}）`);
  await new Promise(() => {});
}

export async function runScaffoldApplyCommand({ root, values, args }) {
  const targetDir = path.resolve(values.target || args[1] || path.join(root, values.name || 'new-app'));
  const cfgPath = values.config ? path.resolve(root, values.config) : path.join(root, 'aipart-scaffold.json');
  if (!fs.existsSync(cfgPath)) throw Error('请通过 --config 指定脚手架编排配置文件 aipart-scaffold.json');
  const scaffold = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const result = executeScaffoldSteps(scaffold, {
    targetDir,
    tag: values.tag,
    answers: { project_name: path.basename(targetDir) },
  });
  console.log(values.json ? JSON.stringify(result, null, 2) : `脚手架已落地至 ${result.targetDir}`);
  return result;
}
