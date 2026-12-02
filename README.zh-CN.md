<div align="center">

<img src=".github/assets/logo.png" alt="aipart" width="132" />

# aipart

**让团队里的每个 AI 遵循同一套规则。**

团队成员用 Claude Code、Codex、DeepSeek，各用各的。aipart 让它们读同一份项目文档、遵守同一套规则、经过同样的检查，写出来的代码像出自同一个团队。

[![CI](https://github.com/name-q/aipart/actions/workflows/ci.yml/badge.svg)](https://github.com/name-q/aipart/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/aipart?color=fc7b0c)](https://www.npmjs.com/package/aipart)
[![node](https://img.shields.io/node/v/aipart?color=fcc054)](package.json)
[![license](https://img.shields.io/badge/license-MIT-f8e8c0)](LICENSE)

[English](README.md) · **简体中文**

</div>

---

## 为什么需要

每个人用不同的 AI 时，每个 AI 都从零开始。它不知道路由在哪里维护、有哪些公共方法、团队上周刚定了什么约定。结果是一个仓库里五种写法，规则只存在某个人的聊天记录里。

aipart 统一的是 AI 拿到的输入，而不是 AI 本身：

- **统一的项目骨架**：每个 AI 读同一份 `AGENTS.md` 和 `docs/DEVELOPMENT.md`，知道什么内容写在哪里。
- **真正生效的规则**：一句话描述约定，AI 把它接进项目自己的代码检查、提交钩子和 CI，并验证确实能拦住。
- **项目档案**：AI 对技术栈的分析存进仓库，下一个 AI 不管是哪家的，都能接着做。

aipart 不内置任何框架规则或检查工具，只管规则和开关，项目相关的工作交给 AI。

## 快速开始

```sh
cd 你的项目
npx aipart init
```

`init` 会一步步带你完成：

1. **选择 AI**：OpenAI（API Key 或 ChatGPT 登录）、DeepSeek，或 Claude（官方 Key、第三方服务 URL + Key、沿用本机 Claude Code）。
2. **描述项目**：一句话说明项目，也可以跳过。
3. **勾选文档**：执行计划默认勾选，产品需求和设计稿可选。
4. **交给 AI**，分三步完成：分析项目、补全文档、把已有的检查整理成规则。前端项目没有代码检查时，AI 会选择并安装一套。

之后直接运行 `npx aipart` 打开控制台。

> 需要 Node.js 22.13 或以上。界面默认中文，加 `-en`（或 `--lang en`，或设置 `AIPART_LANG=en`）切换为英文。

## 一句话新增规则

```sh
npx aipart ask "前端代码中不允许写 event() 方法"
```

1. AI 只读相关代码，给出每个位置的建议级别和理由：

   | 位置 | 含义 |
   | --- | --- |
   | `code` 编写 | 写代码时，由编辑器或代码检查提示 |
   | `commit` 提交 | 提交前的钩子 |
   | `ci` | 流水线 |

   每个位置可以是提醒（`warn`）、阻断（`error`）或不拦截。
2. 你选择按建议落实、逐个调整，或者放弃。这时项目还没有任何改动。
3. AI 用项目自己的工具实现，运行检查，确认合法写法通过、违规写法被拦住，再把规则写进 `docs/DEVELOPMENT.md` 的「团队规则」一节。

之后可以开关整条规则或其中一个位置，AI 会同步修改检查。停用规则时，AI 撤掉检查，并把规则从文档里删掉。规则本身保存在 aipart 里，随时可以重新启用。

## 什么写在哪里

骨架告诉每个 AI 和每个人，每类信息放在哪里。接手的人看不到之前的对话，只能读仓库。

| 内容 | 存在哪里 | 什么时候写 |
| --- | --- | --- |
| 长期有效的约定和规则 | `docs/DEVELOPMENT.md` | 开发中出现了以后都要遵循的写法，附一个能打开的路径 |
| 本轮做了什么 | `CHANGELOG.md` | 每个需求都记一条 |
| 开发过程：目标、步骤、做过的决定、还没做完的部分 | `docs/exec-plans/` | 只在复杂需求时写 |
| 和 AI 的对话原文、密钥、真实用户数据 | 不存 | — |

### 项目骨架

```text
你的项目/
├── AGENTS.md              所有 AI 的入口：项目概况、文档地图、工作方式
├── CLAUDE.md              只有一行 @AGENTS.md，让 Claude Code 读同一份
├── CHANGELOG.md           迭代变更记录，一个分支一节
├── docs/
│   ├── DEVELOPMENT.md     项目结构、路由、接口、公共方法、范例页面、团队规则
│   ├── exec-plans/        可选，默认勾选：active/ 进行中，completed/ 已完成
│   ├── product-specs/     可选：一个需求一份文档
│   └── design-docs/       可选：设计说明和设计稿链接
└── .aipart                规则、项目档案、加密后的凭据（需要提交）
```

aipart 只创建缺少的文件，不覆盖已有文件，由 AI 在原有内容上补充。

## 命令

| 命令 | 作用 |
| --- | --- |
| `aipart` | 打开控制台；新项目直接进入 `init` |
| `aipart init` | 接入项目，或重新对齐已接入的项目 |
| `aipart ask "<约定>"` | 新增或修改规则 |
| `aipart enable <序号> [code\|commit\|ci] [warn\|error]` | 启用规则或其中一个位置。序号就是控制台里规则前的数字 |
| `aipart disable <序号> [code\|commit\|ci]` | 停用规则或其中一个位置 |
| `aipart sync` | 让 AI 核对项目，处理待落地的规则 |
| `aipart check [--json]` | 只读状态，不调用 AI，有问题时退出码为 1，可以放进 CI |
| `aipart ai use <工具> [--team]` | 切换个人使用的 AI；加 `--team` 同时修改项目推荐值 |
| `aipart recover` | 恢复中断的写入 |

常用参数：`--ai <openai|claude|deepseek>`、`--model <模型>`、`--yes`（非交互）、`--full-access`（本次不再逐项确认）、`--plain`（按行输出，不用全屏界面）、`-en` / `--lang en`。

## 工作方式

- **分步执行**：每个任务拆成几步，每一步开一个新的 AI 会话，只带这一步需要的内容：你的描述、项目档案和相关规则。每完成一步立即保存，中途失败后重新运行，会跳过已完成的步骤。
- **项目档案**：AI 记下技术栈、已有检查和需要关注的文件，aipart 给这些文件算内容指纹。文件有变化时（包括未提交的改动），控制台会提示对齐。你选择之前不会调用 AI。
- **所有 AI 都在 aipart 里执行**：API 模型只能用一组受限的工具（列目录、读、搜索、写、执行、提问、提交），范围限制在项目目录内，不能访问 `.git`、`.aipart`、`node_modules`、`.env*` 和凭据文件；执行命令时去掉 AI 凭据环境变量。本机 Claude Code 在后台运行，每一步操作显示在同一条时间线上。
- **你说了算**：默认每次写文件和执行命令前都要你确认。在 Git 管理的项目里可以切换为完整权限，改动用 `git diff` 查看和撤回。
- **项目语言**：骨架和交给 AI 的任务说明，使用第一个运行 `init` 的人的语言，团队文档不会一半中文一半英文。

## 数据保存

| 位置 | 内容 | 是否提交 |
| --- | --- | --- |
| 项目根目录的 `.aipart` | SQLite 文件：规则、落地记录、项目档案、加密后的凭据 | 提交。凭据用 AES-256-GCM 加密，密钥只在本机 |
| `~/.aipart/projects/<哈希>/` | 个人选择的 AI 和模型、任务进度、写入日志 | 不提交，可用 `AIPART_HOME` 改位置 |
| `~/.aipart/credential-vault.key` | 本机解密密钥，权限 0600 | 不提交 |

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
lib/task/         任务拆步、任务说明、受限工具
lib/ui/           全屏 Ink 界面和按行输出
lib/i18n/         中英文文字目录
```

环境变量：`AIPART_LANG`、`AIPART_HOME`、`AIPART_PLAIN=1`、`AIPART_NO_SPLASH=1`、`AIPART_NO_ANIMATION=1`、`NO_COLOR`。

## 许可

[MIT](LICENSE) © name-q
