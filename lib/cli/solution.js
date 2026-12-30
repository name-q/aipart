// CLI 解决方案生产侧命令入口：
// - aipart distill [规则序号或ID] [--dir <草稿目录>] [--slug <标识>] [--git] [--verify]
// - aipart publish [草稿目录或标识] [--namespace <空间>] [--slug <标识>] [--version <x.y.z>] [--public|--private] [--run-checks|--no-validation]
import { credentialSession } from '../auth/credential-session.js';
import { currentLogin, identify } from '../platform/terminal.js';
import { approveOrSkip } from './solution-prompts.js';
import { distillSolutionDraft } from '../solution/distill.js';
import { resolveDraftDir, runDraftChecks } from '../solution/draft.js';
import { buildPublishRequest, publishSolutionDraft } from '../solution/publish.js';
import { resolveEndpoint } from './push.js';
import { snapshot } from '../project/rules.js';
import { read } from '../project/files.js';
import { manifest } from '../project/project.js';

async function createPlatformRequester(values) {
  const login = currentLogin();
  if (!values.url && !values.token && login) {
    let captured;
    await identify(login, (conn) => {
      if (conn.readOnly) throw Error('当前终端会话只有只读权限，没有发布权限');
      captured = conn;
    });
    return {
      instance: captured.owner.instance,
      requestFn: (apiPath, method = 'GET', body) => captured.request(apiPath, method, body),
    };
  }
  const endpoint = resolveEndpoint(values);
  if (!endpoint.token) {
    throw Error('尚未登录 aipart Platform，请先运行 `aipart login` 或 `aipart platform login`');
  }
  return {
    instance: endpoint.baseUrl,
    async requestFn(apiPath, method = 'GET', body) {
      const res = await fetch(`${endpoint.baseUrl}${apiPath}`, {
        method,
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${endpoint.token}`,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      const jsonBody = await res.json().catch(() => ({}));
      if (!res.ok) {
        const msg = jsonBody?.msg || jsonBody?.error?.message || jsonBody?.message || `HTTP ${res.status}`;
        throw Object.assign(Error(msg), { status: res.status, code: jsonBody?.code });
      }
      return { data: jsonBody?.data ?? jsonBody };
    },
  };
}

export async function runDistillCommand({ root, values, args }) {
  const selector = args[0];
  const ai = values.ai ?? (read(root, manifest) !== null ? snapshot(root).ai : undefined);
  const creds = credentialSession(root);
  if (ai) creds.restore(ai);

  const runDistill = () =>
    distillSolutionDraft(root, {
      selector,
      includeGit: Boolean(values.git),
      draftDir: values.dir,
      slug: values.slug || values.name,
      version: values.revision,
      ai,
      model: values.model,
    });

  const { draftDir, draft, secretWarnings } = ai
    ? await creds.run(ai, runDistill)
    : await runDistill();

  let validationRecord = draft.authorValidation;
  if (values.verify) {
    validationRecord = runDraftChecks(draftDir, { cwd: root });
  }

  const output = {
    draft_dir: draftDir,
    solution_id: draft.payload.solution_id,
    slug: draft.payload.slug,
    version: draft.payload.version,
    payload_digest: draft.payloadDigest,
    constraint_count: draft.payload.constraints.length,
    scaffold_count: draft.payload.scaffolds.length,
    check_count: draft.payload.checks.length,
    has_validation_record: Boolean(validationRecord),
    validation_stale: draft.validationStale,
    secret_warnings: secretWarnings,
  };

  if (values.json) {
    console.log(JSON.stringify(output, null, 2));
    return output;
  }

  console.log(`已生成本地明文解决方案草稿（尚未上传）：`);
  console.log(`  草稿目录：${draftDir}`);
  console.log(`  方案标识：${draft.payload.solution_id} (${draft.payload.slug} @ v${draft.payload.version})`);
  console.log(
    `  包含内容：约束 ${draft.payload.constraints.length} 条 · 代码骨架 ${draft.payload.scaffolds.length} 个 · 检查项 ${draft.payload.checks.length} 项`,
  );
  if (validationRecord) {
    console.log(`  验证记录：已关联当前载荷本地检查记录（${validationRecord.checks.length} 项）`);
  } else if (draft.validationStale) {
    console.log(`  验证记录：旧检查记录因载荷变更已失效，可按需运行检查或直接发布`);
  } else {
    console.log(`  验证记录：未附带检查记录（可在审阅后直接发布，或加 --run-checks 记录检查）`);
  }
  if (secretWarnings.length) {
    console.warn(`  注意：草稿中检测到 ${secretWarnings.length} 处疑似密钥/Token，请审阅确认（不强制阻断）：`);
    for (const w of secretWarnings) {
      console.warn(`    - ${w.file}:${w.line} (${w.kind})`);
    }
  }
  console.log(`请在编辑器中审阅修改该草稿目录，确认无误后运行 \`aipart publish "${draftDir}"\` 发布。`);
  return output;
}

export async function runPublishCommand({ root, values, args }) {
  const draftDir = resolveDraftDir(root, values.dir || args[0]);
  if (values['run-checks']) {
    runDraftChecks(draftDir, { cwd: root });
  }

  const visibility = values.public ? 'public' : values.private ? 'private' : undefined;
  const preview = buildPublishRequest(draftDir, {
    namespace: values.namespace,
    slug: values.slug || values.name,
    version: values.revision,
    visibility,
    includeValidation: !values['no-validation'],
  });

  if (values['dry-run']) {
    if (values.json) console.log(JSON.stringify(preview.requestBody, null, 2));
    else {
      console.log(`待发布方案预览（dry-run）：`);
      console.log(JSON.stringify(preview.requestBody, null, 2));
    }
    return preview.requestBody;
  }

  if (!values.yes && !values.json) {
    const summaryLines = [
      `草稿目录：${draftDir}`,
      `方案身份：${preview.requestBody.solution_id} (${preview.requestBody.namespace ? '@' + preview.requestBody.namespace + '/' : ''}${preview.requestBody.slug})`,
      `发布版本：v${preview.requestBody.version} · 可见性：${preview.requestBody.visibility}`,
      `载荷内容：约束 ${preview.requestBody.payload.constraints.length} 条 · 代码骨架 ${preview.requestBody.payload.scaffolds.length} 个`,
      preview.requestBody.author_validation
        ? `验证记录：附带 ${preview.requestBody.author_validation.checks.length} 项本地检查记录`
        : preview.skippedStaleValidation
          ? '验证记录：原记录因载荷改动已自动跳过，本次不附带验证记录'
          : '验证记录：本次不附带验证记录',
    ];
    for (const w of preview.secretWarnings) {
      summaryLines.push(`提醒：疑似密钥/Token 位于 ${w.file}:${w.line} (${w.kind})`);
    }
    const ok = await approveOrSkip(summaryLines);
    if (!ok) {
      console.log('已取消发布，本地草稿已保留。');
      return null;
    }
  }

  const { instance, requestFn } = await createPlatformRequester(values);
  const published = await publishSolutionDraft(draftDir, {
    requestFn,
    instance,
    namespace: values.namespace,
    slug: values.slug || values.name,
    version: values.revision,
    visibility,
    includeValidation: !values['no-validation'],
  });

  if (values.json) {
    console.log(JSON.stringify(published.result, null, 2));
  } else {
    console.log(
      `已发布解决方案 ${published.result.address} (v${published.result.version} · ${published.result.visibility}) 至 ${instance}`,
    );
  }
  return published.result;
}
