// CLI 与 Platform 双向打通入口：
// - aipart login [--url http://127.0.0.1:8080] [--user admin] [--password admin]
// - aipart push rule [no|id] [--scaffold <keyword>] [--projects a,b] [--url <platform>] [--token <pat>]
// - aipart push scaffold --repo <gitlab-url> [--name <slug>] [--projects a,b] [--url <platform>] [--token <pat>]
// - aipart pull [id] [--category rule|scaffold] [--project <tag>] [--url <platform>] [--token <pat>]
// - aipart apply <id> [--target <dir>] [--tag <tag>] [--local] [--url <platform>] [--token <pat>]
// - aipart bridge [--port 47821]
import fs from 'node:fs';
import path from 'node:path';
import { repairSync, syncAfterLogin } from './repair.js';
import {
  applyPulledPack,
  buildRuleBundle,
  buildScaffoldBundle,
  executeScaffoldSteps,
  materializePackBundle,
} from '../platform/bundle.js';
import {
  listenBridge,
  loadBundledPlatformUrl,
  readBridgeBinding,
  saveBridgeBinding,
} from '../platform/bridge.js';

export function resolveEndpoint(values = {}) {
  const binding = readBridgeBinding();
  const base =
    values.url ||
    binding?.platform_url ||
    loadBundledPlatformUrl() ||
    'http://127.0.0.1:8080';
  return {
    baseUrl: base.replace(/\/+$/, ''),
    token: values.token || binding?.api_token || process.env.AIPART_PLATFORM_TOKEN || '',
    user: values.user || process.env.AIPART_PLATFORM_USER || '',
    password: values.password || process.env.AIPART_PLATFORM_PASSWORD || '',
  };
}

function splitList(raw) {
  return String(raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

export async function loginPlatformCli({ baseUrl, username, password }) {
  const res = await fetch(`${baseUrl}/api/v1/auth/cli-login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw Error(body?.msg || body?.error?.message || body?.message || `登录失败（HTTP ${res.status}）`);
  }
  const data = body?.data ?? body;
  if (!data?.access_token) {
    throw Error('服务端未返回有效的 CLI 访问令牌');
  }
  const saved = saveBridgeBinding({
    platform_url: baseUrl,
    api_token: data.access_token,
    user: data.user?.username || username,
    paired_at: new Date().toISOString(),
  });
  return { ...data, platform_url: saved.platform_url };
}

async function ensureAuthenticatedHeaders(endpoint) {
  let token = endpoint.token;
  if (!token && endpoint.user && endpoint.password) {
    const logged = await loginPlatformCli({
      baseUrl: endpoint.baseUrl,
      username: endpoint.user,
      password: endpoint.password,
    });
    token = logged.access_token;
  }
  const headers = { 'content-type': 'application/json' };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

async function platformFetchJson(endpoint, apiPath, init = {}) {
  const headers = {
    ...(await ensureAuthenticatedHeaders(endpoint)),
    ...(init.headers ?? {}),
  };
  const res = await fetch(`${endpoint.baseUrl}${apiPath}`, {
    ...init,
    headers,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    const msg =
      body?.msg ||
      body?.error?.message ||
      body?.message ||
      (res.status === 401
        ? '未登录 Platform，请先运行 `aipart login --user admin --password admin` 或在网页点击「触发本机端口关联」'
        : `请求失败（HTTP ${res.status}）`);
    throw Error(msg);
  }
  return body?.data ?? body;
}

export async function runLoginCommand({ values }) {
  const endpoint = resolveEndpoint(values);
  const username = values.user || process.env.AIPART_PLATFORM_USER || 'admin';
  const password = values.password || process.env.AIPART_PLATFORM_PASSWORD || 'admin';
  const data = await loginPlatformCli({
    baseUrl: endpoint.baseUrl,
    username,
    password,
  });
  await syncAfterLogin();
  if (values.json) {
    console.log(JSON.stringify(data, null, 2));
  } else {
    console.log(
      `已登录 aipart Platform（${data.platform_url}），账号：${data.user?.username || username}，令牌：${data.token_masked || '已保存'}`,
    );
  }
  return data;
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
      const result = await platformFetchJson(endpoint, '/api/v1/packs/push', {
        method: 'POST',
        body: JSON.stringify(bundle),
      });
      console.log(
        values.json
          ? JSON.stringify(result, null, 2)
          : `已推送老员工经验规则「${bundle.name}」(${result.id || bundle.slug}) 至 ${endpoint.baseUrl}`,
      );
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
      const result = await platformFetchJson(endpoint, '/api/v1/packs/push', {
        method: 'POST',
        body: JSON.stringify(bundle),
      });
      console.log(
        values.json
          ? JSON.stringify(result, null, 2)
          : `已推送脚手架「${bundle.name}」(${result.id || bundle.slug}) 至 ${endpoint.baseUrl}`,
      );
      return result;
    }
    throw Error('用法：aipart push <rule [序号|ID] | scaffold --repo <GitLab地址>> [--scaffold 关键词] [--projects a,b]');
  };
}

export async function runPullCommand({ root, values, args }) {
  const endpoint = resolveEndpoint(values);
  const packId = args[0] && args[0] !== 'list' ? args[0] : '';

  if (!packId) {
    const qs = new URLSearchParams();
    if (values.category) qs.set('category', values.category);
    if (values.projects) qs.set('project', values.projects);
    if (values.name) qs.set('q', values.name);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    const data = await platformFetchJson(endpoint, `/api/v1/store${suffix}`);
    const items = data?.items ?? [];
    if (values.json) {
      console.log(JSON.stringify(data, null, 2));
      return data;
    }
    console.log(`经验广场共 ${items.length} 项可拉取的脚手架与经验规则（${endpoint.baseUrl}）：`);
    for (const item of items) {
      const kindLabel = item.kind === 'scaffold' ? '[脚手架]' : '[经验规则]';
      const ver = item.kind === 'scaffold' ? item.gitlab_tags?.[0]?.name || 'latest' : `v${item.version}`;
      const projs = (item.projects ?? []).length ? ` · 关联:${item.projects.join('/')}` : '';
      console.log(`  ${item.id.padEnd(12)} ${kindLabel} ${item.name} (${ver})${projs}`);
    }
    return data;
  }

  const pack = await platformFetchJson(endpoint, `/api/v1/store/${encodeURIComponent(packId)}`);
  const unpacked = materializePackBundle(root, pack);
  if (values.json) {
    console.log(JSON.stringify({ pack, unpacked }, null, 2));
  } else {
    console.log(
      `已从 Platform 拉取「${pack.name}」(${pack.id}) 至 ${unpacked.packRelDir}/（共 ${unpacked.writtenFiles.length} 个文件，指引：${unpacked.guideRelPath}）`,
    );
  }
  return { pack, unpacked };
}

export async function runApplyCommand({ root, values, args }) {
  const packId = args[0];
  if (!packId) {
    throw Error('用法：aipart apply <经验规则或脚手架ID> [--target <目录>] [--tag <GitLabTag>] [--local]');
  }
  const endpoint = resolveEndpoint(values);
  const pack = await platformFetchJson(endpoint, `/api/v1/store/${encodeURIComponent(packId)}`);
  const targetDir = values.target ? path.resolve(process.cwd(), values.target) : root;
  const result = applyPulledPack(root, pack, {
    targetDir,
    tag: values.tag,
    answers: values.name ? { project_name: values.name } : {},
    skipClone: Boolean(values.local),
    ai: values.ai || 'claude',
  });
  if (values.json) {
    console.log(JSON.stringify(result, null, 2));
  } else if (result.kind === 'scaffold') {
    console.log(
      `已应用脚手架「${pack.name}」(${pack.id} @ ${result.tag}) 至 ${result.targetDir}，指引与配置位于 ${result.guidePath}`,
    );
  } else {
    console.log(
      `已将老员工经验规则「${pack.name}」(${result.id}) 注入当前工程 .aipart，完整对话决策与 Diff 指引位于 ${result.guidePath}`,
    );
  }
  return result;
}

export async function runBridgeCommand({ root, values }) {
  const sync = repairSync({ background: true });
  const { port, url, server } = await listenBridge({
    port: values.port,
    workspace: root,
    onPair: (info) => {
      console.log(`已关联 Platform：${info.platform_url}${info.user ? ' (@' + info.user + ')' : ''}`);
      void sync.start();
    },
  });
  void sync.start();
  console.log(`aipart 本机桥接已启动：${url}（工作区：${root}，端口 ${port}）`);
  await new Promise((resolve) => server.once('close', resolve));
  sync.stop();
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
