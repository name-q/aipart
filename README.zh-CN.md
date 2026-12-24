<div align="center">

<img src=".github/assets/logo.png" alt="aipart" width="132" />

# aipart

**让团队里的每个 AI 遵循同一套规则。**

团队成员可以各自选用 Claude Code、Codex 或 DeepSeek。有了 aipart，这些 AI 都能查阅同一份项目文档，按同一套规则写代码。代码经过相同的检查，风格也更一致。

[![CI](https://github.com/name-q/aipart/actions/workflows/ci.yml/badge.svg)](https://github.com/name-q/aipart/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/aipart?color=fc7b0c)](https://www.npmjs.com/package/aipart)
[![node](https://img.shields.io/node/v/aipart?color=fcc054)](package.json)
[![license](https://img.shields.io/badge/license-MIT-f8e8c0)](LICENSE)

[English](README.md) · **简体中文**

</div>

---

## 为什么需要

团队成员各用各的 AI，每个 AI 接手时都得从头了解项目。它不知道路由在哪里维护、哪些公共方法可以复用，也不清楚团队上周约定了哪些写法。久而久之，同一个仓库里出现了五种写法，团队的约定却只留在某个人的聊天记录里。

aipart 让团队继续使用各自熟悉的 AI，同时为它们提供相同的项目信息和规则。

- **统一的项目骨架**：每个 AI 都读同一份 `AGENTS.md` 和 `docs/DEVELOPMENT.md`，知道各类内容该写在哪里。
- **能自动检查的团队规则**：用一句话描述约定，AI 就会把它落实到项目自己的代码检查、提交钩子和 CI 中，再验证这些检查能否拦住违规写法。
- **项目档案**：AI 会把对项目技术栈的分析结果保存在仓库里，即使换用其他厂商的 AI，也能接着做。

aipart 本身不内置框架规则或检查工具。它负责管理规则及其启用状态，AI 则负责在项目中落实这些规则。

## 快速开始

```sh
cd 你的项目
npx aipart init
```

`init` 会引导你完成以下步骤。

1. **选择 AI**：可选 OpenAI、DeepSeek 或 Claude。OpenAI 支持 API Key 或 ChatGPT 登录。使用 Claude 时，可以填写官方 Key，提供第三方服务的 URL 和 Key，或沿用本机的 Claude Code。
2. **描述项目**：用一句话介绍项目，也可以跳过这一步。
3. **勾选文档**：执行计划默认勾选，产品需求和设计稿按需勾选。
4. **交给 AI**：AI 先分析项目，再补全文档，最后把已有的检查整理成规则。如果前端项目还没有代码检查工具，AI 会选择并安装一套。

初始化完成后，运行 `npx aipart` 即可打开控制台。

> 需要 Node.js 22.13 或更高版本。界面默认使用中文。要切换到英文，可以加上 `-en` 或 `--lang en`，也可以设置 `AIPART_LANG=en`。

## 一句话新增规则

```sh
npx aipart ask "前端代码中不允许写 event() 方法"
```

1. AI 先以只读方式查看相关代码，再针对每个阶段推荐检查级别，并说明理由。

   | 阶段 | 在哪里检查 |
   | --- | --- |
   | `code` 编写 | 在编辑器或代码检查工具中提示 |
   | `commit` 提交 | 在提交前的钩子中检查 |
   | `ci` | 在 CI 流水线中检查 |

   每个阶段都可以选择提醒（`warn`）、阻断（`error`）或不拦截。
2. 你可以直接接受建议，也可以逐项调整或放弃。做决定前，项目不会有任何改动。
3. AI 用项目自己的工具落实规则并运行检查，确认符合规则的写法能通过，违规写法会按设置触发提醒或阻断。验证通过后，AI 会把规则写入 `docs/DEVELOPMENT.md` 的「团队规则」一节。

之后，你可以启用或停用整条规则，也可以只调整某个阶段，AI 会同步更新对应的检查。停用整条规则时，AI 会移除相关检查，并从文档中删除这条规则。aipart 仍会保留规则，方便你随时重新启用。

## 什么写在哪里

接手项目的人只能看到仓库里的内容，看不到之前的对话。项目骨架给每类信息都留了固定的位置，方便团队成员和 AI 查找和记录。

| 内容 | 保存位置 | 记录时机 |
| --- | --- | --- |
| 长期有效的约定和规则 | `docs/DEVELOPMENT.md` | 团队确定一种写法要长期沿用时，记下约定并附上对应的文件路径 |
| 本轮改动 | `CHANGELOG.md` | 每个需求记一条 |
| 开发目标、步骤、已做的决定和待办事项 | `docs/exec-plans/` | 只在处理复杂需求时记录 |
| 和 AI 的对话原文、密钥、真实用户数据 | 不存 | — |

### 项目骨架

```text
你的项目/
├── AGENTS.md              所有 AI 的入口，包含项目概况、文档索引和工作方式
├── CLAUDE.md              只需一行 @AGENTS.md，Claude Code 就能读取同一份文档
├── CHANGELOG.md           迭代变更记录，每个分支单独一节
├── docs/
│   ├── DEVELOPMENT.md     项目结构、路由、接口、公共方法、范例页面、团队规则
│   ├── exec-plans/        可选，默认勾选：active/ 进行中，completed/ 已完成
│   ├── product-specs/     可选：一个需求一份文档
│   └── design-docs/       可选：设计说明和设计稿链接
└── .aipart                规则、项目档案、加密后的凭据（需要提交）
```

aipart 只创建缺少的文件。对于已有文件，AI 会保留原文，在此基础上补充内容。

## 命令

| 命令 | 作用 |
| --- | --- |
| `aipart` | 打开控制台。如果是新项目，则直接进入 `init` |
| `aipart init` | 首次接入项目，或重新对齐已接入的项目 |
| `aipart ask "<约定>"` | 新增或修改规则 |
| `aipart enable <序号> [code\|commit\|ci] [warn\|error]` | 启用整条规则或某个阶段的检查。序号是控制台中规则前面的数字 |
| `aipart disable <序号> [code\|commit\|ci]` | 停用整条规则或某个阶段的检查 |
| `aipart sync` | 让 AI 核对项目现状，处理待落地的规则 |
| `aipart check [--json]` | 以只读方式检查项目状态，无需调用 AI。发现问题时返回退出码 1，可用于 CI |
| `aipart ai use <工具> [--team]` | 切换自己使用的 AI。加上 `--team` 也会更新项目推荐使用的 AI |
| `aipart recover` | 恢复中断的写入 |
| `aipart repair` | 批量修复所选巡检问题，可继续检查并修复全局同类问题 |
| `aipart bridge [--port 47821]` | 启动本机网页桥接。同一端口再次启动会先停止旧桥接，再由新终端的工作区接管。若是其他程序占用则报错，不自动换端口 |
| `aipart platform` | 连接企业 Platform，查看当前平台、账号、组织与目录关联。与连接 AI 分开管理 |
| `aipart platform import <文件>` | 导入从 Platform 下载的连接设置。设置不含凭据；夹带令牌、口令或密钥的文件整份拒绝。企业分发可用 `AIPART_PLATFORM_SETTINGS` 预置同一份设置 |
| `aipart platform login` / `logout` | 通过浏览器授权或退出。断网退出只清除本机授权，可在网页「已授权设备」中撤销 |
| `aipart platform link [目录] [项目]` / `unlink` | 把本地仓库的作用目录关联到可见的平台项目，需本人确认。不上传源码，不修改项目文件 |
| `aipart platform verify` / `projects` / `doctor` | 在线核对身份与关联、列出可见项目、输出脱敏诊断 |

常用参数：`--ai <openai|claude|deepseek>`、`--model <模型>`、`--yes`（非交互）、`--full-access`（本次不再逐项确认）、`--plain`（按行输出，不用全屏界面）、`-en` / `--lang en`。

## 发布规则和经验

在控制台选择「查看规则」→ 选中一条规则 →「上传到 Platform」，选择「规则」或「经验」。核对最近一次终端授权的账号、平台地址和文字预览，确认后直接发布到市集，**该平台所有用户可见**，不是组织内部投稿。

规则包含标题、正文、例外和决策；经验还包含已有的落地总结和验证方法。详情页不会附带对话、工作区文件或 Diff。请检查文字中是否有敏感信息。同一账号和组织下，两类条目分别更新，互不覆盖。

## 巡检修复

通过 `aipart login` 或 `aipart platform login` 授权终端后，在目标仓库运行 `aipart repair`，或在控制台选择「巡检修复」。使用最近一次终端授权，无需保持网页打开或启动桥接。空格勾选问题，回车后选择「修复」。核对仓库、分支和文件并验证模型连接后，所选问题一次交给模型。连接不可用时重新接入。

所选项修复成功后立即发送巡检 ID，不向 Platform 上传源码、补丁或报告。**即使只选了部分问题，Platform 也会归档整次巡检。** 取消或仍有遗留时不发送。离线时显示「已完成，待同步」，该巡检不再列出。控制台、巡检修复和桥接在启动及重连时自动补发，重新登录也会重试。只有实例、用户和组织都匹配才会发送。

同步或排队后可选择「检查」，在整个工作区查找并修复与所选问题同类的其他问题，不重复上报。两步都需要确认写入，不执行命令，也不提交或推送 Git。

## 工作方式

- **分步执行**：aipart 把任务拆成多个步骤，每一步都开启新的 AI 会话，只带上这一步需要的内容，包括你的描述、项目档案和相关规则。每完成一步就保存进度。如果中途失败，重新运行时会跳过已完成的步骤。
- **项目档案**：AI 会记录技术栈、已有的检查和需要关注的文件，aipart 会根据文件内容计算指纹。只要这些文件发生变化，即使改动还没提交，控制台也会提示你对齐。只有在你选择对齐后，aipart 才会调用 AI。
- **所有 AI 都在 aipart 中运行**：API 模型只能在项目目录内使用一组受限工具，包括列出目录、读取文件、搜索、写入文件、执行命令、提问和提交结果。这些工具无法访问 `.git`、`.aipart`、`node_modules`、`.env*` 或凭据文件。执行命令时，aipart 会从环境变量中移除 AI 凭据。本机的 Claude Code 在后台运行，每一步操作都会显示在同一条时间线上。
- **由你确认操作**：默认情况下，每次写入文件或执行命令都需要你先确认。在 Git 管理的项目中，你可以切换到完整权限模式，用 `git diff` 查看改动，再按需撤回。
- **项目语言**：首次运行 `init` 时使用的语言决定了项目骨架和 AI 任务说明的语言，团队文档也能保持一致，避免中英文混杂。

## 数据保存

| 位置 | 内容 | 是否提交 |
| --- | --- | --- |
| 项目根目录的 `.aipart` | SQLite 文件，保存规则、落地记录、项目档案和加密后的凭据 | 提交。凭据使用 AES-256-GCM 加密，密钥仅保存在本机 |
| `~/.aipart/projects/<哈希>/` | 个人选用的 AI 和模型、任务进度、写入日志 | 不提交，可通过 `AIPART_HOME` 更改存储位置 |
| `~/.aipart/credential-vault.key` | 本机解密密钥，权限 0600 | 不提交 |
| `~/.aipart/platform/` | Platform 连接设置、会话摘要、目录关联。待发通知只保存实例地址、用户 ID、组织 ID 和巡检 ID | 不提交 |
| `~/.aipart/platform/bridge.json` | `aipart login` 或网页配对保存的桥接地址和终端令牌 | 不提交 |
| 系统安全存储（钥匙串等） | `aipart platform login` 的访问令牌与续期材料。不可用时只保存在当前进程，不写明文文件 | 不提交 |

## 参与开发

```sh
npm ci
npm run check        # 代码检查 + 测试
npm run build:logo   # 从 logo.png 重新生成终端标志（需要 macOS）
```

```text
bin/aipart.js     入口
lib/cli/          命令、控制台、AI 连接、任务执行
lib/ai/           OpenAI、DeepSeek、Anthropic 和 Claude Code 客户端
lib/auth/         ChatGPT 登录、加密凭据
lib/project/      .aipart 存储、规则、项目档案、文档骨架
lib/task/         任务拆分、任务说明、受限工具
lib/ui/           全屏 Ink 界面和按行输出
lib/i18n/         中英文文案
```

环境变量：`AIPART_LANG`、`AIPART_HOME`、`AIPART_PLAIN=1`、`AIPART_NO_SPLASH=1`、`AIPART_NO_ANIMATION=1`、`NO_COLOR`。

## 许可

[MIT](LICENSE) © name-q
