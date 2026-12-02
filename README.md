<div align="center">

<img src=".github/assets/logo.png" alt="aipart" width="132" />

# aipart

**One rulebook for every AI on your team.**

Teammates use Claude Code, Codex, DeepSeek, whatever they like. aipart gives all of them the same project docs, the same rules, and the same checks, so the code they write looks like it came from one team.

[![CI](https://github.com/name-q/aipart/actions/workflows/ci.yml/badge.svg)](https://github.com/name-q/aipart/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/aipart?color=fc7b0c)](https://www.npmjs.com/package/aipart)
[![node](https://img.shields.io/node/v/aipart?color=fcc054)](package.json)
[![license](https://img.shields.io/badge/license-MIT-f8e8c0)](LICENSE)

**English** · [简体中文](README.zh-CN.md)

</div>

---

## Why

When each person on a team works with a different AI, every AI starts from zero. It doesn't know where routes live, which helpers already exist, or which conventions the team agreed on last week. You end up with five styles in one repo, and rules that only live in someone's chat history.

aipart fixes the inputs, not the AI:

- **A shared project skeleton.** Every AI reads the same `AGENTS.md` and `docs/DEVELOPMENT.md`, and knows where to write what.
- **Rules that are actually enforced.** Describe a convention in one sentence. An AI wires it into your own lint, commit hooks, and CI, then proves it works.
- **A project archive.** The AI's analysis of your stack is saved in the repo, so the next AI, from any vendor, picks up where the last one stopped.

aipart itself ships no framework rules and no linters. It keeps the rulebook and the switches, and lets the AI do the project-specific work.

## Quick start

```sh
cd your-project
npx aipart init
```

`init` walks you through it:

1. **Pick an AI.** OpenAI (API key or sign in with ChatGPT), DeepSeek, or Claude (Anthropic key, a gateway URL + key, or your local Claude Code).
2. **Describe the project** in one sentence, or skip it.
3. **Choose docs.** Execution plans are on by default. Product specs and design docs are optional.
4. **Let the AI work** in three steps: analyze the project, fill in the docs, then turn your existing checks into rules. If a frontend project has no linter, it picks one and installs it.

After that, just run `npx aipart` to open the dashboard.

> Requires Node.js 22.13 or later. The UI is Chinese by default. Add `-en` (or `--lang en`, or set `AIPART_LANG=en`) for English.

## Add a rule in one sentence

```sh
npx aipart ask "Never call event() in frontend code"
```

1. The AI reads the related code (read-only) and proposes how strict each stage should be, with a reason for each:

   | Stage | Meaning |
   | --- | --- |
   | `code` | While writing, in the editor or linter |
   | `commit` | In the pre-commit hook |
   | `ci` | In your pipeline |

   Each stage is `warn`, `error` (block), or off.
2. You accept, adjust stage by stage, or walk away. Nothing has changed in your project yet.
3. The AI implements it with your project's own tools, runs the check, confirms that good code passes and bad code is caught, and documents the rule under "Team rules" in `docs/DEVELOPMENT.md`.

Turn a rule or a single stage on or off later, and the AI updates the checks to match. Disabling a rule removes its checks and its doc entry. aipart keeps the rule, so you can turn it back on.

## Where things go

The skeleton tells every AI, and every person, where each kind of information belongs. Whoever picks up the work next can't see your chat, only the repo.

| What | Where | When to write it |
| --- | --- | --- |
| Conventions everyone must follow from now on | `docs/DEVELOPMENT.md` | As soon as one comes up, with a path you can open |
| What this round of work changed | `CHANGELOG.md` | One entry per requirement |
| Goal, steps, decisions, what's left | `docs/exec-plans/` | Only for complex work that spans modules or sessions |
| Raw AI conversations, secrets, real user data | Never stored | — |

### The skeleton

```text
your-project/
├── AGENTS.md              Entry point for every AI: overview, doc map, how to work
├── CLAUDE.md              One line, @AGENTS.md, so Claude Code reads the same file
├── CHANGELOG.md           Iteration log, one section per branch
├── docs/
│   ├── DEVELOPMENT.md     Structure, routes, APIs, shared code, example pages, team rules
│   ├── exec-plans/        Optional, on by default: active/ and completed/
│   ├── product-specs/     Optional: one spec per requirement
│   └── design-docs/       Optional: design notes and links
└── .aipart                Rules, project archive, encrypted credentials (commit this)
```

aipart creates missing files only. Existing files are never overwritten. The AI fills them in on top of what's there.

## Commands

| Command | What it does |
| --- | --- |
| `aipart` | Open the dashboard, or start `init` in a new project |
| `aipart init` | Set up the project, or re-align an existing one |
| `aipart ask "<rule>"` | Add or change a rule |
| `aipart enable <no> [code\|commit\|ci] [warn\|error]` | Turn a rule or one stage on. `<no>` is the rule number shown in the dashboard |
| `aipart disable <no> [code\|commit\|ci]` | Turn a rule or one stage off |
| `aipart sync` | Let the AI re-check the project and land pending rules |
| `aipart check [--json]` | Read-only status, no AI calls, exits 1 on problems. Use it in CI |
| `aipart ai use <tool> [--team]` | Switch your AI. `--team` also changes the project default |
| `aipart recover` | Roll back an interrupted write |

Common flags: `--ai <openai|claude|deepseek>`, `--model <id>`, `--yes` (non-interactive), `--full-access` (no per-step prompts for this run), `--plain` (line output instead of full screen), `-en` / `--lang en`.

## How it works

- **Step by step.** Each task is split into steps, and each step runs in a fresh AI session with only what it needs: your description, the archive, the relevant rules. Finished steps are saved right away. If a run fails halfway, the next run skips what's done.
- **The project archive.** The AI records your stack, its checks, and which files matter. aipart fingerprints those files. When any of them change, even uncommitted, the dashboard suggests a sync. No AI is called until you choose to.
- **Every AI runs inside aipart.** API models get a small sandboxed tool set (list, read, search, write, run, ask, submit) limited to the project directory, with no access to `.git`, `.aipart`, `node_modules`, `.env*` or credential files. AI credentials are stripped from commands it runs. Local Claude Code runs headless in the background, and its steps stream into the same timeline.
- **You stay in control.** By default every file write and command needs your approval. Switch to full access when you work in a Git repo and review changes with `git diff`.
- **Project language.** The skeleton and AI prompts use the language of whoever ran `init` first, so a team's docs never end up half Chinese and half English.

## Data

| Location | Contents | Commit it? |
| --- | --- | --- |
| `.aipart` in the project root | SQLite file: rules, landing records, project archive, encrypted credentials | Yes. Credentials are AES-256-GCM encrypted and the key never leaves your machine |
| `~/.aipart/projects/<hash>/` | Your AI and model choice, task progress, write log | No. Override with `AIPART_HOME` |
| `~/.aipart/credential-vault.key` | Local decryption key, mode 0600 | No |

## Development

```sh
npm ci
npm run check        # lint + tests
npm run build:logo   # regenerate terminal logo pixels from logo.png (macOS)
```

```text
bin/aipart.js     entry point
lib/cli/          commands, dashboard, AI connection, task runner
lib/ai/           OpenAI, DeepSeek, Anthropic and Claude Code clients
lib/auth/         ChatGPT sign-in, encrypted credential vault
lib/project/      .aipart storage, rules, archive, doc skeleton
lib/task/         task steps, prompts, sandboxed tools
lib/ui/           full-screen Ink UI and plain line output
lib/i18n/         zh / en text catalogs
```

Environment variables: `AIPART_LANG`, `AIPART_HOME`, `AIPART_PLAIN=1`, `AIPART_NO_SPLASH=1`, `AIPART_NO_ANIMATION=1`, `NO_COLOR`.

## License

[MIT](LICENSE) © name-q
