// 项目文档骨架（跟随项目语言）和项目层的界面提示（跟随界面语言）。
export default {
  // 骨架里的占位标记，用来判断文档是否还没补全。
  placeholder: 'TODO',
  projectName: '<Project name>',
  docs: {
    agents: {
      intro: 'TODO: one or two sentences on what this project does and its stack.',
      docsTitle: 'Docs',
      docsHeader: ['Path', 'Contents'],
      rows: {
        development:
          'Development guide and team rules: layout, routing, APIs, shared helpers, reference pages, common patterns, rules and how they are checked',
        changelog: 'Changes per iteration',
      },
      workTitle: 'How to work',
      readFirst: 'Read docs/DEVELOPMENT.md before starting a task.',
      work: [
        'Before adding data conversion, API calls, shared helpers or image handling, look for an existing implementation. Ask the product owner about ambiguities that affect behavior.',
        'Follow the layout, shared helpers and reference pages in the development guide instead of starting a new style.',
        'docs/DEVELOPMENT.md is the team\'s agreed guide: read it, do not edit it while developing. If it disagrees with the code, point out the file and the difference in your reply and let the developer decide. When the developer asks for a change, edit the existing entry instead of adding a new one.',
        'Never put conversation transcripts, secrets or real user data in the repository.',
        'When you find a convention a tool could check (lint, type checks, commit hooks, CI), remind the developer to add it as a team rule instead of only writing it in the docs.',
      ],
      flow: {
        title: 'Development flow',
        intro:
          'Whoever picks this up next cannot see earlier conversations, only the repository, so keep a record in the docs while you change code.',
        resume:
          ' Before starting, check docs/exec-plans/active/ for a plan for the same request. If there is one, continue from the first step not yet checked off.',
        changelogOnly: 'After each change, add an entry under this week\'s section of CHANGELOG.md.',
        small:
          '**Small change**: touches one or two files, adds no new page or API, and does not change existing interactions. When done, add an entry under this week\'s section of CHANGELOG.md.',
        request: '**Request**: everything else, including anything you are unsure about. Do these in order:',
        spec: 'Write `<date>-<request>.md` in docs/product-specs/: background, what to build, acceptance criteria. Write "To be confirmed" for anything the user did not make clear; do not make it up. If the request already has a document, add to it.',
        plan: 'Write `<date>-<branch>-<request>.md` in docs/exec-plans/active/: the goal, a step checklist and open questions. Write it before writing code.',
        code: 'Write the code. Check off each step in the plan as you finish it and note decisions and reasons; if you stop midway, write down the next step.',
        codePlain: 'Write the code.',
        finish: ({ plans, specs }) =>
          (plans ? 'When done, move the plan to completed/ and add' : 'When done, add') +
          ' an entry under this week\'s section of CHANGELOG.md' +
          (plans && specs
            ? ', linking the plan and the product spec'
            : plans
              ? ', linking the plan'
              : specs
                ? ', linking the product spec'
                : '') +
          '.',
        listDocs: 'In both cases, end your reply with a list of the docs you created or changed.',
        listDocsPlain: 'End your reply with a list of the docs you changed.',
      },
      changelogTitle: 'Changelog',
      changelog: [
        'Section headings are `## <Monday of this week> <branch>`, e.g. `## 2026-12-07 147`. Always use the Monday of the week, not today\'s date.',
        'Before writing, work out this week\'s Monday and the current branch. If that heading exists, write under it; otherwise add a new section at the top of the file and leave older sections alone.',
        'If you work on different branches in the same week, each branch gets its own section.',
        'Write one entry per request per week, naming the request and what was done that week. If the same request continues within the week, add to its entry; in a later week, add a new entry under the new section and leave last week\'s entry as it is.',
      ],
    },
    development: {
      title: 'Development guide',
      intro:
        'Read this before starting a task, then read the code related to it. Give every convention a path that can be located; write "Not found" when there is no evidence.',
      sections: {
        structure: {
          title: 'Project structure',
          body: 'TODO: main directories and what each one is for.',
        },
        routes: {
          title: 'Routing',
          body: 'TODO: where routes are maintained and how to find a page entry from a URL.',
        },
        api: {
          title: 'APIs',
          body: 'TODO: where they are defined, how to call them, and how the request layer is wrapped.',
        },
        components: {
          title: 'Shared components and helpers',
          body: 'TODO: where each lives and what already exists.',
        },
        example: {
          title: 'Reference page',
          body: 'TODO: which page is the best reference, and its layout and code structure.',
        },
        patterns: {
          title: 'Common patterns',
          body: 'TODO: how this project handles forms, lists, error handling and similar cases.',
        },
        rules: {
          title: 'Team rules',
          body: 'TODO: for each rule, the convention, its exceptions, and which check enforces it while coding, on commit and in CI.',
        },
      },
    },
    changelog: { title: 'Changelog' },
    optional: {
      execPlans: {
        label: 'Execution plans',
        description: 'Goals, steps and decisions for requests that span sessions',
        row: 'Execution plans: in progress in active/, finished in completed/',
        readme: `# Execution plans

Except for small changes, every request gets a plan here before code is written, so whoever picks it up does not have to dig through chat history. See "Development flow" in AGENTS.md for what counts as a small change.

- Plans in progress go in \`active/\`, named \`<date>-<branch>-<request>.md\`.
- Write the goal, a step checklist, decisions and reasons, and open questions.
- Update progress after each step. If you stop midway, write down the next step.
- When done, move it to \`completed/\` and link it from the matching CHANGELOG entry.
`,
      },
      productSpecs: {
        label: 'Product specs',
        description: 'One document per request, with background and acceptance criteria',
        row: 'Product specs: background, goals, acceptance criteria',
        readme: `# Product specs

One document per request, named \`<date>-<request>.md\`. Describe the background, the problem to solve, and the acceptance criteria.

Update the document when the request changes. Keep the original file for shipped requests and record later changes in a new document.
`,
      },
      designDocs: {
        label: 'Design docs',
        description: 'Design notes and links to design files',
        row: 'Design notes and links to design files',
        readme: `# Design docs

Design notes and links to design files. Do not put large files here.

Record visual guidelines, interaction notes, and the product spec each design belongs to. When a design changes, note what changed.
`,
      },
    },
  },
  issues: {
    missing: 'Missing {name}',
    claudeEntry: '{file} does not reference {entry}',
    legacy: '{file} still has old aipart markers. Run aipart init to clean them up',
    missingDir: 'Missing directory {dir}/',
    ruleUnreadable: 'Cannot read rule: {message}',
    pending: 'Not applied: {title}',
    failed: ({ title, error }) => 'Failed to apply: ' + title + (error ? ' — ' + error : ''),
    ruleFileMissing: '{title}: registered file does not exist {file}',
    noArchive: 'No project profile yet. Run aipart reconcile',
    drift: ({ files, reason }) =>
      'Base files changed, so the rules and the project may disagree: ' + files.join(', ') + (reason ? ' (' + reason + ')' : '') + '. Consider reconciling',
    outdatedArchive: 'The project profile uses an old format and needs its base files listed again. Consider reconciling',
    archiveUnreadable: 'Cannot read project profile: {message}',
    unsupportedAI: 'The previously configured tool is no longer supported. Run aipart init to choose again.',
  },
  errors: {
    invalidDocs: 'Optional docs must be one of {names}',
    notInitialized: 'Project is not set up yet. Run aipart init first',
    needsNewer: 'This project needs a newer aipart',
    chooseAI: 'Choose one of {names}',
    outdated: 'Project version is old. Run aipart init to upgrade',
  },
  upgrade: {
    untitled: 'Untitled rule',
    legacyConfig: 'Config registered by an older version',
  },
  rule: {
    invalidScope: 'Invalid scope',
    required: 'Please fill in the {name}',
    title: 'title',
    content: 'convention',
    invalidLevel: 'Invalid level: {stage} = {value}. Must be "warn", "error" or false',
    stagesObject: 'stages must be an object, e.g. {"code":"warn"}',
    invalidStage: 'Invalid stage: {stage}. Must be code, commit or ci',
    invalidFile: 'Invalid registered file path',
    notObject: 'A rule must be an object',
    invalidId: 'Invalid rule id',
    invalidStatus: 'Invalid rule status',
    failedReason: 'A failed rule needs a reason',
    changed: 'The rule has changed. Please review it again',
  },
  archive: {
    pathList: 'Profile {name} must be an array of paths',
    invalidPath: 'Profile {name} has an invalid path',
    notObject: 'The profile must be an object',
    noSummary: 'The profile is missing its summary',
    noTool: 'A profile check is missing its tool name',
    checkFiles: 'check files',
  },
  files: {
    outside: 'Path is outside the project: {name}',
    symlink: 'Path contains a symbolic link: {name}',
    rulesChanged: 'Project rules have changed. Please retry',
    busy: 'The project is being written. Once that process has exited, run aipart recover',
    interrupted: 'There is an interrupted change. Run aipart recover',
    fileChanged: 'File has changed. Please retry: {name}',
    changedDuringValidation: 'Files changed during validation. Run aipart recover',
    badLock: 'Write lock is corrupted',
    stillRunning: 'Another process is still modifying the project',
    otherChange: 'Found another change: {name}',
  },
  storage: {
    legacyDir: ({ files }) =>
      'The .aipart directory in this project is from an older version and still has files: ' +
      files.join(', ') +
      '. Move them out and run again',
    both: 'The project has both .aipart and .aipart.sqlite. Keep only one',
    previousNotFile: '.aipart.sqlite is not a regular file',
    nodeVersion: 'The rule store needs Node.js 22.13 or later',
    symlink: 'The rule store cannot be a symbolic link',
    notDatabase: '.aipart in this project is not a rule store file. Move it out and run again',
  },
};
