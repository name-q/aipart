// 项目文档骨架（跟随项目语言）和项目层的界面提示（跟随界面语言）。
export default {
  // 骨架里的占位标记，用来判断文档是否还没补全。
  placeholder: '待补充',
  projectName: '<项目名>',
  docs: {
    agents: {
      intro: '待补充：一两句话说明项目做什么、用什么技术。',
      docsTitle: '文档',
      docsHeader: ['路径', '内容'],
      rows: {
        development:
          '开发规范和团队规则：目录结构、路由、接口、公共方法、范例页面、常见写法、规则及其检查方式',
        changelog: '迭代变更记录',
      },
      workTitle: '工作方式',
      readFirst: '开始任务前先读 docs/DEVELOPMENT.md。',
      work: [
        '新增数据转换、接口调用、公共方法或图片处理前，先查项目已有实现；有影响行为的歧义时问业务方。',
        '沿用开发规范里的目录、公共方法和范例页面写法，不另起一套。',
        '文档和代码不一致时，以代码为准修正文档，并在回复里说明。',
        '发现一条能用工具检查的约定（lint、类型检查、提交钩子、CI 等）时，提醒开发者把它加成团队规则，不要只写在文档里。',
      ],
      // 开发流程：按勾选的可选目录拼出来。specs 是产品需求，plans 是执行计划。
      flow: {
        title: '开发流程',
        intro: '接手的人看不到之前的对话，只能读仓库，所以改代码的同时要把过程留在文档里。',
        resume:
          '开始前先看 docs/exec-plans/active/ 有没有同一需求的计划，有就从计划里没勾掉的那一步接着做。',
        changelogOnly: '每次改完，在 CHANGELOG.md 本周的小节里记一条。',
        small:
          '**小改动**：只改一两个文件，不加新页面、新接口，也不改已有的交互。改完在 CHANGELOG.md 本周的小节里记一条。',
        request: '**需求**：其他情况都算，拿不准时也按需求处理。按顺序做：',
        spec: '在 docs/product-specs/ 写 `<日期>-<需求名>.md`：背景、要做什么、验收标准。用户没说清的写「待确认」，不要编。同一需求已有文档时在原文件里补充。',
        plan: '在 docs/exec-plans/active/ 写 `<日期>-<分支名>-<需求名>.md`：目标、步骤清单、待确认的问题。写代码前先写好。',
        code: '写代码。每做完一步就在计划里勾掉，记下决定和原因；中途停下时写明下一步做什么。',
        codePlain: '写代码。',
        finish: ({ plans, specs }) =>
          (plans ? '做完后把计划移到 completed/，' : '做完后') +
          '在 CHANGELOG.md 本周的小节里记一条' +
          (plans && specs
            ? '，附上计划和产品需求的链接'
            : plans
              ? '，附上计划的链接'
              : specs
                ? '，附上产品需求的链接'
                : '') +
          '。',
        alwaysTitle: '不论大小：',
        always: [
          '出现以后都要遵循的写法，补进 docs/DEVELOPMENT.md 对应小节，附一个可定位的示例路径。',
          '对话原文、密钥、真实用户数据不写进仓库。',
          '回复的最后列出这次新建或改动的文档。',
        ],
      },
      changelogTitle: '变更记录',
      changelog: [
        '小节标题为 `## <本周一的日期> <分支名>`，例如 `## 2026-12-07 147`。日期固定写这一周的周一，不写当天。',
        '写之前先算出本周一的日期和当前分支：这个标题已经存在就写进去，不存在就在文件顶部新建一节，历史小节不动。',
        '同一周在不同分支开发，各分支各写一节。',
        '每个需求每周记一条，写清需求名和这一周做了什么。同一周内继续开发同一需求时，补充到原条目；到了下一周在新的一节另记一条，不改上周的条目。',
      ],
    },
    development: {
      title: '开发规范',
      intro:
        '开始任务前先读这一份，再看与任务相关的代码。每条约定附一个可以定位的路径，没有依据的写「未发现」。',
      sections: {
        structure: { title: '项目结构', body: '待补充：主要目录和各自的职责。' },
        routes: { title: '路由', body: '待补充：在哪里维护，如何从 URL 找到页面入口。' },
        api: { title: '接口', body: '待补充：在哪里定义，如何调用，请求层怎么封装。' },
        components: { title: '公共组件和方法', body: '待补充：分别放在哪里，已经有哪些。' },
        example: {
          title: '范例页面',
          body: '待补充：哪个页面最适合当范例，它的目录和代码结构。',
        },
        patterns: {
          title: '常见写法',
          body: '待补充：表单、列表、错误处理等场景在本项目里的写法。',
        },
        rules: {
          title: '团队规则',
          body: '待补充：每条规则的约定、例外，以及它在编写、提交、CI 中由什么检查拦截。',
        },
      },
    },
    changelog: { title: '变更记录' },
    optional: {
      execPlans: {
        label: '执行计划',
        description: '跨会话的需求记录目标、步骤和决定',
        row: '执行计划：进行中的在 active/，完成的在 completed/',
        readme: `# 执行计划

需求跨多个模块，或一次会话做不完时，在这里留一份计划，接手的人不用翻聊天记录。

- 进行中的放在 \`active/\`，文件名为 \`<日期>-<分支名>-<需求名>.md\`。
- 写目标、步骤清单、决定和原因、未解决的问题。
- 每完成一步就更新进度。中途停下时，写明下一步做什么。
- 完成后移到 \`completed/\`，在 CHANGELOG 对应条目附上链接。
- 计划里得出的长期约定，补进 \`docs/DEVELOPMENT.md\`。
`,
      },
      productSpecs: {
        label: '产品需求',
        description: '一个需求一份文档，记录背景和验收标准',
        row: '产品需求：背景、目标、验收标准',
        readme: `# 产品需求

一个需求一份文档，文件名为 \`<日期>-<需求名>.md\`。写清背景、要解决的问题、验收标准。

需求改变后同步更新本文档。已上线的需求保留原文件，用新的文档记录后续变更。
`,
      },
      designDocs: {
        label: '设计稿',
        description: '设计说明和设计稿链接',
        row: '设计说明和设计稿链接',
        readme: `# 设计稿

放设计说明和设计稿链接，不直接放大文件。

记录视觉规范、交互说明，以及设计稿对应的产品需求文档。设计变更时补充说明变更内容。
`,
      },
    },
  },
  issues: {
    missing: '缺少 {name}',
    claudeEntry: '{file} 没有引用 {entry}',
    legacy: '{file} 里还有旧版 aipart 标记，请运行 aipart init 清理',
    missingDir: '缺少目录 {dir}/',
    ruleUnreadable: '规则无法读取：{message}',
    pending: '待落地：{title}',
    failed: ({ title, error }) => '落地失败：' + title + (error ? ' — ' + error : ''),
    ruleFileMissing: '{title}：登记的文件不存在 {file}',
    noArchive: '还没有项目档案，请运行 aipart reconcile',
    drift: ({ files, reason }) =>
      '基础文件有变化，规则和项目可能不一致：' + files.join('、') + (reason ? '（' + reason + '）' : '') + '。建议抹平差异',
    outdatedArchive: '项目档案是旧版格式，需要重新列出基础文件。建议抹平差异',
    archiveUnreadable: '项目档案无法读取：{message}',
    unsupportedAI: '先前配置的工具已不受支持，请运行 aipart init 重新选择。',
  },
  errors: {
    invalidDocs: '可选文档只能是 {names}',
    notInitialized: '项目尚未接入，请先运行 aipart init',
    needsNewer: '项目版本需要更新的 aipart',
    chooseAI: '请选择 {names}',
    outdated: '项目版本较旧，请运行 aipart init 升级',
  },
  upgrade: {
    untitled: '未命名规则',
    legacyConfig: '旧版登记的配置',
  },
  rule: {
    invalidScope: '无效的应用范围',
    required: '请填写{name}',
    title: '标题',
    content: '约定内容',
    invalidLevel: '无效的拦截级别：{stage} = {value}，只能是 "warn"、"error" 或 false',
    stagesObject: 'stages 应为对象，例如 {"code":"warn"}',
    invalidStage: '无效的生效位置：{stage}，只能是 code、commit、ci',
    invalidFile: '登记的文件路径无效',
    notObject: '规则必须是对象',
    invalidId: '规则编号无效',
    invalidStatus: '规则状态无效',
    failedReason: '落地失败的规则需要说明原因',
    changed: '规则已发生修改，请重新查看',
  },
  archive: {
    pathList: '档案的 {name} 应为路径数组',
    invalidPath: '档案的 {name} 有无效路径',
    notObject: '档案必须是对象',
    noSummary: '档案缺少分析总结',
    noTool: '档案的检查项缺少工具名',
    checkFiles: '检查项文件',
  },
  files: {
    outside: '路径越界：{name}',
    symlink: '路径包含符号链接：{name}',
    rulesChanged: '项目规则已变化，请重试',
    busy: '项目正在写入；确认进程已结束后运行 aipart recover',
    interrupted: '有中断的修改，请运行 aipart recover',
    fileChanged: '文件已变化，请重试：{name}',
    changedDuringValidation: '验证期间文件已变化，请运行 aipart recover',
    badLock: '写锁损坏',
    stillRunning: '仍有进程在修改项目',
    otherChange: '存在其他修改：{name}',
  },
  storage: {
    legacyDir: ({ files }) =>
      '项目里的 .aipart 目录来自更早的版本，仍有文件：' +
      files.join('、') +
      '。请移走后再运行',
    both: '项目中同时存在 .aipart 和 .aipart.sqlite，请保留其中一个',
    previousNotFile: '.aipart.sqlite 不是普通文件',
    nodeVersion: '规则库需要 Node.js 22.13 或更新版本',
    symlink: '规则库不能是符号链接',
    notDatabase: '项目里的 .aipart 不是规则库文件，请先移走后再运行',
  },
};
