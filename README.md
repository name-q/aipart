<div align="center">

<img src=".github/assets/logo.png" alt="aipart" width="132" />

# aipart

**One rulebook for every AI on your team.**

Your teammates can each use the AI they prefer, whether that's Claude Code, Codex, or DeepSeek. With aipart, each AI reads the same project docs and follows the same rules. The same checks apply to everyone's code, keeping it consistent across the team.

[![CI](https://github.com/name-q/aipart/actions/workflows/ci.yml/badge.svg)](https://github.com/name-q/aipart/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/aipart?color=fc7b0c)](https://www.npmjs.com/package/aipart)
[![node](https://img.shields.io/node/v/aipart?color=fcc054)](package.json)
[![license](https://img.shields.io/badge/license-MIT-f8e8c0)](LICENSE)

**English** · [简体中文](README.zh-CN.md)

</div>

---

## Why

When teammates use different AI tools, each AI starts from scratch. It doesn't know where routes are defined, which helpers already exist, or what the team agreed on last week. You end up with five coding styles in one repo while the team's conventions sit in someone's chat history.

aipart gives each AI the same project context and rules, so teammates can keep using the tools they know.

- **A shared project skeleton.** Every AI reads the same `AGENTS.md` and `docs/DEVELOPMENT.md` to learn where each kind of information belongs.
- **Enforceable team rules.** Describe a convention in one sentence. The AI adds checks to your project's linter, commit hooks, and CI, then verifies that they catch violations.
- **A project archive.** The AI saves its analysis of your stack in the repo. The next AI can pick up where it left off, even if you switch providers.

aipart manages the rules and tracks which ones are enabled. The AI handles the project-specific work. aipart doesn't bundle framework rules or linters.

## Quick start

```sh
cd your-project
npx aipart init
```

`init` guides you through setup.

1. **Pick an AI.** Choose OpenAI, DeepSeek, or Claude. For OpenAI, use an API key or sign in with ChatGPT. For Claude, use an Anthropic key, a gateway URL and key, or your local Claude Code installation.
2. **Describe the project** in one sentence, or skip this step.
3. **Choose docs.** Execution plans are on by default. Product specs and design docs are optional.
4. **Let the AI set up the project.** It analyzes the project, fills in the docs, then turns your existing checks into rules. If your frontend project has no linter, the AI chooses one and installs it.

After that, just run `npx aipart` to open the dashboard.

**Port usage:** Interactive setup and the dashboard start a local bridge and close it on exit. Startup asks the previous bridge to release the port, then stops all remaining TCP listeners on `47821`, including unrelated applications, forcibly if necessary. Use `npx aipart --port 47822` to keep other services running. Non-interactive calls, `--offline`, `--yes`, and `--json` skip automatic startup.

> Requires Node.js 22.13 or later. The interface defaults to Chinese. To switch to English, pass `-en` or `--lang en`, or set `AIPART_LANG=en`.

## Add a rule in one sentence

```sh
npx aipart ask "Never call event() in frontend code"
```

1. The AI reviews the relevant code in read-only mode, recommends a level for each stage, and explains each choice.

   | Stage | Where the check runs |
   | --- | --- |
   | `code` | In the editor or linter as you write code |
   | `commit` | In the pre-commit hook |
   | `ci` | In your pipeline |

   Each stage can warn (`warn`), block (`error`), or stay off.
2. Accept the recommendations, adjust them stage by stage, or cancel. At this point, the AI hasn't changed any project files.
3. The AI implements the rule with your project's own tools and runs the checks. Once it verifies that compliant code passes and violations trigger the warning or error you chose, it documents the rule under "Team rules" in `docs/DEVELOPMENT.md`.

You can later turn an entire rule or a single stage on or off. The AI updates the checks to match. Disabling an entire rule removes its checks and its entry in the docs. aipart keeps the rule so you can enable it again.

## Where things go

The next person to pick up the work can read the repo but can't see your chat history. The project skeleton gives people and AI tools a common place to look for each kind of information.

| What | Where | When to write it |
| --- | --- | --- |
| Long-term team conventions and rules | `docs/DEVELOPMENT.md` | When the team adopts a convention, record it with the relevant file path |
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

aipart creates any missing files. For existing files, the AI adds to the content and preserves what's already there.

## Commands

| Command | What it does |
| --- | --- |
| `aipart` | Open the dashboard, or start `init` in a new project |
| `aipart init` | Set up a project for the first time or bring an existing setup back in sync |
| `aipart ask "<rule>"` | Add or change a rule |
| `aipart enable <no> [code\|commit\|ci] [warn\|error]` | Turn a rule or one stage on. `<no>` is the rule number shown in the dashboard |
| `aipart disable <no> [code\|commit\|ci]` | Turn a rule or one stage off |
| `aipart sync` | Have the AI check the project and apply any pending rules |
| `aipart check [--json]` | Check project status in read-only mode without calling the AI. Use it in CI to flag problems with exit code 1 |
| `aipart ai use <tool> [--team]` | Switch your AI. `--team` also changes the project default |
| `aipart recover` | Roll back an interrupted write |
| `aipart repair` | Repair selected audit findings and optionally fix similar issues across the workspace |
| `aipart bridge [--port 47821]` | Run the web bridge in the foreground. Stops existing TCP listeners on 47821 by default. On other ports, only a previous bridge is replaced |
| `aipart platform` | Connect to enterprise Platform and see the current platform, account, organization and directory links. Managed separately from AI connections |
| `aipart platform import <file>` | Import connection settings downloaded from Platform. They contain no credentials; files carrying tokens, passwords or keys are rejected entirely. Enterprises can preset the same file with `AIPART_PLATFORM_SETTINGS` |
| `aipart platform login` / `logout` | Authorize in the browser or sign out. Signing out offline only clears local authorization; revoke the device under Authorized devices on the web |
| `aipart platform link [dir] [project]` / `unlink` | Link a working directory in the local repo to a visible Platform project after you confirm. No source is uploaded and no project files change |
| `aipart platform verify` / `projects` / `doctor` | Verify identity and links online, list visible projects, print redacted diagnostics |

Common flags: `--ai <openai|claude|deepseek>`, `--model <id>`, `--yes` (non-interactive), `--full-access` (no per-step prompts for this run), `--plain` (line output instead of full screen), `-en` / `--lang en`.

## Publish rules and experiences

Choose **View rules**, select a rule and choose **Modify rule**. Describe the change. Your AI decides whether to revise the original, add an independent rule or keep an existing one. With a writable Platform connection, approving the plan publishes the rule ID, title, text, exceptions and decisions after successful implementation. **Everyone on that Platform can see them.** You can choose to apply locally without publishing. Automatic publishing and `aipart push rule <number>` preserve existing examples without uploading new code or conversations. Retry pending publications from the rule details.

**Upload to Platform** offers **Rule** and **Experience**, each with or without recorded examples. Experiences include any implementation summary and verification method. Manual text-only uploads remove previous attachments. Recorded examples include the individual rule's conversation, operations, diffs and excerpts of added lines, without reading current workspace files. Check the account, Platform URL and entire preview for sensitive information before publishing.

After a rule plan is approved, Aipart saves a pending rule and its Platform package ID in the project’s `.aipart` before implementation. Interrupted, failed and incomplete work retains that record. The installed version advances only on full success. **Platform packages** lists IDs, status and versions for rules, experiences and scaffolds. Rule details also show the local ID and source IDs. These links travel with `.aipart` instead of staying in a personal directory.

Rules and experiences are versioned separately from `1.0.0`. Platform increments the last number only when published content changes. Identical uploads and display edits do not create releases. **View rules** checks linked releases. Choose **Update to latest** to have your AI compare the local rule and the latest release, including any local edits in its proposal. The version is saved only after approval and successful implementation. Remote patches are not applied directly and updates are not republished. Publishing changes to another author's rule creates your own derivative. Authors can download a snapshot with `aipart pull <pack-id> --revision 1.0.0` without changing the installed version.

Open the `aipart` dashboard in the initialized target project before sending a rule from the web. Interactive startup takes over `127.0.0.1:47821`, terminating remaining listeners on that default port. The bridge stops on exit. Use `--offline` to skip the bridge and version checks. Aipart checks rule and source IDs for duplicates. Confirm new rules in the terminal to start AI planning and implementation. The web acknowledgment only confirms delivery.

Platform connections are optional. Rule version synchronization requires a compatible service with version queries and `expected_version` checks on publication.

## Audit repair

Authorize the terminal with `aipart login` or `aipart platform login`, then run `aipart repair` in the target repository or choose **Audit repair** on the dashboard. It uses the most recent terminal authorization. No open browser or bridge is required. Select findings with Space, press Enter and choose **Repair**. Aipart checks the repository, branch, files and model connection before sending the selection as one task. Reconnect when prompted.

After a successful repair, Aipart automatically sends only the audit run ID to Platform, never the source, patch or report. **Platform archives the entire audit even for a partial selection.** Cancelled or unfinished repairs are not reported. Offline completions are queued and hidden from the list. The dashboard, repair command and bridge retry on startup and reconnection. Signing in also retries pending notifications. The instance, user and organization must all match.

After sending or queuing the notification, you can check the whole workspace and fix other instances of the selected issues. This does not send a second notification. Both steps require write approval and never run shell commands, commit or push.

## How it works

- **Step by step.** Each step of a task runs in a fresh AI session with just the context it needs from your description, the archive, and the relevant rules. aipart saves progress after each step. If a run fails partway through, the next run skips the completed steps.
- **The project archive.** The AI records your project's stack, existing checks, and files to watch. aipart fingerprints the contents of those files. If any change, the dashboard suggests a sync, even before you commit. aipart calls the AI only when you choose to sync.
- **Every AI runs inside aipart.** API models have a small set of tools to list, read, search, write, run commands, ask questions, and submit results. These tools are limited to the project directory and can't access `.git`, `.aipart`, `node_modules`, `.env*`, or credential files. aipart removes AI credentials from the environment before running a command. Local Claude Code runs headless in the background, and each step appears in the same timeline as it happens.
- **You stay in control.** By default, the AI asks for approval before writing a file or running a command. In a Git repo, you can switch to full access and review changes with `git diff`.
- **Project language.** The skeleton and AI prompts use the language of whoever ran `init` first, so a team's docs never end up half Chinese and half English.

## Data

| Location | Contents | Commit it? |
| --- | --- | --- |
| `.aipart` in the project root | SQLite file containing rules, records of how they were applied, the project archive, and encrypted credentials | Yes. aipart encrypts credentials with AES-256-GCM and keeps the key on your machine |
| `~/.aipart/projects/<hash>/` | Your AI and model choice, task progress, write log | No. Override with `AIPART_HOME` |
| `~/.aipart/credential-vault.key` | Local decryption key, mode 0600 | No |
| `~/.aipart/platform/` | Platform connection settings, session summary and directory links. Pending notifications contain only the instance URL and user, organization and audit run IDs | No |
| `~/.aipart/platform/bridge.json` | Bridge address and terminal token from `aipart login` or web pairing | No |
| System secure store (Keychain etc.) | Access token and refresh material from `aipart platform login`. When unavailable they stay in the current process only, never in a plain file | No |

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
