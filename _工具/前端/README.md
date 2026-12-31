# `_工具\前端\` · 统一刷题页（Vue 3 工程）

这是线上 `/quiz/` 与 `_部署\quiz\` 的**当前实现**：把原来 5000 行的
`..\quiz_spa_template.html` 单文件 SPA 拆成 Vue 工程，行为、DOM 结构与存储口径保持不变。

## 一、技术栈与入口

| 部件 | 选择 | 说明 |
| --- | --- | --- |
| 框架 | Vue 3（`<script setup>`） | 全 JavaScript，不引入 TS |
| 构建 | Vite 6 | `base: '/quiz/'`，产物直接输出到 `..\..\_部署\quiz\` |
| 路由 | Vue Router（hash） | `/#/practice` 等只映射模式预设，科目仍走 `?subject=<key>` |
| 状态 | Pinia | `stores\` 下 12 个 store（catalog / progress / filters / ui / cloud / quiz / bank / tags / backup / exam / jump / view）+ 宿主桥 `quizHost.js`（非 store） |
| UI 库 | Element Plus（按需引入） | 已配 `unplugin-auto-import` / `unplugin-vue-components` + 深色覆盖 `styles\element-overrides.css`；**题卡 / 选项 / 知识点胶囊 / 吸底栏 / 弹窗仍沿用 legacy.css 的 DOM 契约**，新组件可自由使用 `el-*` |

入口链：`index.html` → 先同步加载 `./config.js`（`window.__QUIZ_CONFIG__`）→ `main.js` → `App.vue` → `views\QuizView.vue`。

## 二、目录

```
前端\
├── index.html              Vite 入口（只挂 #app 与 <script src="./config.js">）
├── main.js / App.vue       应用装配（Pinia、router、legacy.css、element 覆盖）
├── vite.config.js          base / 输出目录 / 按需引入 / Vitest 配置
├── public\config.js        开发占位配置（正式构建由 build_quiz.py 覆盖）
├── routers\index.js        /、模式预设、fallback 都指向 QuizView
├── layouts\AppLayout.vue   header + 进度条 + 轻提示 + 抽屉遮罩 + main + 弹窗层
├── views\QuizView.vue      页面装配、全局快捷键、焦点、resize/scroll/popstate
├── components\             TopBar / SettingsPanel / PracticeSettingsDialog / FilterPanel / CloudPanel /
│                           RecordDialog / ContextBar / QuestionPanel / ExamPanel / RichText + 其他弹窗组件 + GearIcon / LogoIcon / HelpTip
├── composables\useShortcuts.js  键盘处理（顺序照抄旧模板）
├── domain\                 声明式领域层（零 Vue/Pinia 静态环依赖）：
│   ├── collections.js      集合策略注册表（COLLECTION_POLICIES / getCollectionPolicy / listCollectionsBy / matchesCollectionQuestion）
│   ├── answerPipeline.js   轻量同步 AOP 答题动作管线（before 短路 → coreMutate → after）
│   └── plugins\            6 个内置答题切面插件（lock-guard / session-keep / requeue / wrong-book / persist / view-and-auto-next）
├── stores\                 见「三」的拆分说明（12 个 store + 1 个宿主桥）：
│   ├── catalog / progress / filters / ui / cloud   叶子 store（cloud 含自动云同步）
│   ├── bank / tags / backup / exam / jump / view   从 quiz.js 拆出的功能子 store
│   ├── quiz.js             主流程编排（判题锁 / 导航 / 模式与重置编排）与仍被引用的门面
│   └── quizHost.js         宿主桥：核心运行时注入能力闭包，供子 store 回调，避免静态循环依赖
├── utils\                  constants / quiz / render / rich / backup / runtime / uiConfig / format
│   └── storage\            core / local / cloud / hybrid（从 legacy 模块改成 ESM，逻辑未变）
├── styles\legacy.css       统一样式入口（按原级联顺序 @import 以下 5 个职责子文件）
│   ├── tokens.css          变量、深色主题、滚动条、通用重置与焦点环（含 select 单层焦点环）
│   ├── layout.css          页面骨架、顶栏、搜索、筛选控制条与考纲章节/知识点筛选
│   ├── question.css        题卡、题头、操作栏、选项、答案区、代码高亮与判题反馈
│   ├── dialogs.css         统计/跳转/备份/帮助/界面设置弹窗、筛选折叠面板与云同步面板
│   └── responsive.css      宽屏精简布局与移动端响应式（含 .q-dock 吸底栏与窄屏表单适配）
├── styles\element-overrides.css  Element Plus 变量对齐旧主题
├── legacy\                 旧单文件模板用的 6 个前端模块（quiz_spa_template.html + --static-legacy 仍依赖）
└── tests\                  Vitest 用例（见下）
```

## 三、状态与渲染约定（改动前必读）

1. **`stores\quiz.js` 是主流程编排与剩余门面**：判题锁、导航、模式切换/重置编排、`afterExam*` 等跨 store 编排仍在 `quiz.js`；`judge / judgeBlank / chooseKey / markByKey` 仍直接读写核心 `st / filters / judgedLock` 并调用 `next / reveal / recordAttempt`，耦合过重故保留在核心。其余能力已分阶段拆到独立 store，组件与快捷键已直连对应子 store（`StatsDialog / JumpDialog / HelpDialog / CloudPanel / RecordDialog / ModeSwitchDialog / FilterPanel / ResetDialog` 与 `useShortcuts.js`），`quiz.js` 只保留核心与仍被引用的门面（`jumpGotoNumber`、`openHelp/openStatsModal/openResetModal/openRecordModal`、备份文本构建/解析、云同步与界面编排入口等），已无引用的薄门面已删除。其余能力分阶段拆到独立 store：
   - **题库窗口 / 分页 / 锚定 → `bank.js`**（随机排序盐、分页窗口、锚定加载与恢复 + `bank` 态）。
   - **考纲标签 / 章节统计 → `tags.js`**（标签目录、知识点分组、按章正确率与总览数据 + `tagCatalogs/tagBusy`；统计弹窗由 `StatsDialog.vue` 模板直接渲染）。
   - **视图渲染管线 / 填空聚焦 → `view.js`**（`boxView / statText / context / progWidth` 与 `focusTick/focusId`，输出结构化视图模型，经宿主回调核心状态）。
   - **自动云同步 → `cloud.js`**（`applyAutoSync/stopAutoSyncTimer/triggerAutoSyncNow/handleAutoSyncDone/autoSyncTick/autoSyncStateInfo` + `autoSync` 运行态 + 模块级 `autoTimer`）。
   - **备份与本地快照 → `backup.js`**（`buildRecordText/parseRecordText/recordAction/openRecordModal/restoreSnapshot` + `recordSnaps/recordText/recordMsg/recordMsgCls`）。
   - **全真模考 → `exam.js`**（组卷/补拉/计分 + `examQuestions/examMeta` + `examController/examPromise/examMap/examSalt`）。
   - **题号跳转 → `jump.js`**（全量索引/网格分页/定位 + `jump` 态 + `jumpView` 结构化视图数据 + `jumpReqId/jumpPromise/jumpRequestedKey`；网格/胶囊/分页由 `JumpDialog.vue` 模板直接渲染并绑定动作）。
   **依赖方向（单向、无静态环）**：`quiz → {bank, tags, view, cloud, backup, exam, jump}`；子 store 只依赖叶子 store / 彼此单向引用（如 `view → {bank, tags, exam}`、`jump → {exam, cloud, ui}`、`backup → cloud`），需要核心状态机、保存或重绘时一律经 `quizHost` 回调，**绝不 import `quiz.js`**。
   **宿主桥约定**：`quiz.js` 在 `bootstrap/switchSubject` 及转调子 store 的门面里调用 `ensureQuizHost()`，把 `save/syncView/resetView/buildBankQuery/ensureWindowAt/wrongIdsFor/remainExcludeForQuery/getPoolList/getBank/focusEl/applyImportedState/cancelExamLoad/resetExamState/invalidateJumpIndex` 等能力闭包注入 `quizHost.js`（沿用 `setCloudHooks` 风格）；子 store 用 `getQuizHost()` 取用，**绑定幂等且不只在 bootstrap**，防止单测跳过 bootstrap 时宿主为空。
   非响应式资源各自暴露 `pendingList()`，由 `tests\helpers\quizTestProbes.js` 的 `pendingPromises()/whenIdle()` 聚合等待，并由 `resetBankForTest()/resetTagsForTest()/resetExamForTest()/resetJumpForTest()` 清理，`resetQuizModuleForTest()` 统一调用，同时清空 `filters` 的会话保留集 `sessionKept`。测试专用探针（`whenIdle/pendingPromises/autoSyncTick/autoSyncStateInfo/bankState/setKeywordRaw/setState`）已从 `quiz.js` 移到 `tests\helpers\quizTestProbes.js`；旧 `window.__api` 兼容接口也从 `QuizView.vue` 移除，改由 `tests\helpers\windowApi.js` 在 `view.spec.js` 挂载前安装、用例结束后清理。
2. **题卡、模考卡与上下文栏已全部模板化（无 `v-html`、无 HTML 字符串拼接）**：
   - `utils\rich.js` 提供 `parseInline` / `tokenizeCode` / `parseRich`，返回结构化 AST 节点（内联代码、Python 分词、非 Python 原始代码块），由 `components\RichText.vue` 渲染并交由 Vue 自动转义。
   - `utils\render.js` 是纯视图模型函数（`contextView / questionView / examQuestionView / examStatusView / examResultView / doneCardView / emptyCardView / statusCardView / bankErrorCardView / moreErrorCardView / questionTags / ansText / ansInline / examRowView`）。
   - `ContextBar.vue`、`QuestionPanel.vue`、`ExamPanel.vue` 直接读取 `useViewStore()` 的 `context` / `boxView` 模板渲染并直接绑定事件（已移除 `boxClick / boxInput / examClick` 事件委托），同时严格保留 `styles\legacy.css` 的类名、层级与 `data-*` 契约。
   - **草稿输入不触发重绘**：`QuestionPanel.vue` 的 `<textarea>` 绑定 `boxView.note.draft` 快照（`:value`），`@input` 只调用 `quiz.syncNoteInput` 写 `st.notes`，**不更新 `boxView`**，因此打字不会触发重绘或打断光标；填空题自动聚焦由组件内 `noteInput` ref + `watch(view.focusTick)` 在 `nextTick` 中调用 `view.applyAutoFocus(noteInput.value)`（同时兼容 `onMounted` 首挂切模式场景）。
   - `boxView / statText / context / progWidth` 仍由 `syncView()`（等价旧 `render()`）在动作后显式刷新。
   两个弹窗同样走模板渲染：`StatsDialog.vue` 直接读 `tags.statsOverview / tags.chapterStats`，`JumpDialog.vue` 依据 `jump.jumpView` 渲染并直接绑定 `jump.jumpGridAction / jump.jumpTo`。
3. **非响应式资源要配 tick**：模块级 `Map`/`Set`（科目 runtime、会话保留集、云同步元数据、标签请求）
   不会让 Pinia getter 失效。已分别用 `catalog.runtimeTick`、`filters.keptTick`、
   `cloud.metaTick`、`quiz.tagBusy` 顶住；新增这类缓存时请照同一模式加 tick，否则会复现
   「poolList 缓存了旧结果」那类难查 bug。
4. **DOM 契约**：`.settings-panel` 是 `display:contents`，其子元素（`.search-wrap`、`.save-wrap`、
   `#filterFold`、`#cloudFold`、`#wrongBar`、`#stat`、`.hint`）必须是 `#settingsPanel` 的**直接子元素**；
   `[hidden]{display:none!important}`；模块显隐靠 `body[data-ui-hide~="<key>"] [data-ui="<key>"]`。
5. **存储兼容是硬要求**：`localStorage` 键（`xxtquiz::<key>`、`::cloud`、`::snap::<slot>`、
   `::snapIndex`、`::filter-open::<key>`、`xxtquiz::last-subject`）、`st` 结构、旧中文键迁移、备份格式、`?subject=<key>` 链接都不能变。
   `last-subject` 只记录上次答题科目、仅存本机，**不进入 `st` / 备份 / 云同步**。
6. **已处理题自动重做清理（仅刷题模式）**：题目只要当前轮有 `done` 或 `revealed`，再次进入时清空该题的
   `picks / done / revealed / notes`，保留 `attempts / right / wrong`；只输入草稿、多选半截选择、只看背题模式不清。
   清理前把当前答案兜底写入 `attempts.lastPick`，已有正式 `lastPick` 时不覆盖，避免解答题正文丢失。
7. **随机顺序题号（`order=rand`，仅 `all/remain/hot`；`wrong/wrongRemain` 固定 `order=ids` 不受影响）**：
   随机只改当前出场顺序——后端返回的当前随机结果列表（`retRanList`）就是新的题序：
   卡片头题号 `posNum`、题号弹窗网格、`jumpGotoNumber`、点击跳转统一取当前 `retRanList` 的下标（展示 1 起）；
   进度条与 `showEndHint` 节流同样按出场位置 `orderPos`。`jump.items` 保留当前出场顺序索引
   （随机时与 `/questions` 同 seed 同序），网格点击走 `data-jump-idx` → `jumpTo(idx)`（按出场下标 `ensureWindowAt` 锚定）。
   **刷新 / 重新进入时随机模式忽略 `lastId` 断点恢复**：`startBankReload` 消费 `restoreLastIdPending` 时把 `st.idx` 置 0，
   每次刷新都从新 `retRanList` 第一题开始、题号从 1 重新计；顺序模式仍保留 `lastId` 恢复。
   不再额外请求 `order=seq` 的 `/question-index`，内部翻页/预取/窗口加载不变。
8. **三项体验约定（2026-12-25）**：
   - 上次答题科目：`utils\constants.js` 的 `LAST_SUBJECT_KEY` = `xxtquiz::last-subject`；`utils\runtime.js` 提供 `readLastSubjectKey()` / `writeLastSubjectKey(key)`（异常静默回退、空值不写）。`switchSubject()` 的同科分支与完成切换都会写入；不进入 `st` / 备份 / 云同步。
   - 根跳转页：`build_quiz.py` 生成的 `_部署\index.html` 在 `location.search || location.hash` 存在时原样转发 `/quiz/ + search + hash`；否则读取 `xxtquiz::last-subject` 并跳 `/quiz/?subject=<encodeURIComponent(key)>`，无记录/异常回退 `/quiz/`；保留 `meta refresh` 兜底。
   - 剩余题手动加错题集：`markStar(q)` 在 `collection === 'remain'` 时调用 `filters.sessionKeptAdd(activeKey, q.id)`（`toggleWrongSet` / `S` / 星标均走此处），当前会话翻页返回仍可见；`sessionKept` 不持久化，刷新后按错题规则移出。`resetQuizModuleForTest()` 清空会话保留集以便测试隔离。
   - 设置下拉框去双层边框：下拉框外层标签用 `label.filter-select`（无 border/background），复选框保留 `.chk`；桌面设置面板与移动端抽屉共用。原 `FilterPanel.vue` 里的刷题设置 / 自动备份 / 云同步随后迁出（见第 9 条）。
9. **设置拆分 / 错题间隔重练 / 管理员用户搜索（2026-12-30）**：
   - **设置入口**：桌面齿轮菜单 `#pcSettingsMenu` 三项——`#pcPracticeEntry`「刷题设置」、`#pcUiEntry`「界面显示」、`#pcRecordEntry`「备份与同步」；移动抽屉同样提供「刷题设置 → 打开」与「备份与同步 → 打开」。`FilterPanel.vue` 只保留筛选；`#cfgAnswerMode` / `#cfgShuffleOptions` / `#cfgDropWrong` / 错题间隔重练参数全部在 `PracticeSettingsDialog.vue`（`ui.modal === 'practice'`）；`#cfgAutoSync` / `#cfgSyncEvery` / `#syncNowBtn` / 本地导出导入 / 快照 / 错题集导出清空 / 内嵌 `CloudPanel` 全部在 `RecordDialog.vue`（标题「备份与同步」，`ui.modal === 'record'`）。顶栏 `TopBar.vue` / `SettingsPanel.vue` 新增 `#syncBtn` 手动同步图标（`data-rec="sync"`，调用 `quiz.syncNowAction()`，`cloud.busy` 时禁用并显示 `is-syncing`）。
   - **错题间隔重练（仅刷题模式生效，背题/模考不触发）**：`stores/quiz.js` 模块级内存态 `requeueQueue / requeueStats / requeueStep / requeueEndPending`（刷新/切科/切集合/改筛选/重置清空，`resetQuizModuleForTest()` 一并清空）。常规题答错按 `opts.requeueCollections` 判断是否入队（`level=0`，`dueStep=step+B`）；重练答对 `level+1`，达到 `M=requeueMaxRetries` 才正式毕业并写 `right`/按 `dropWrongOnCorrect` 清 `wrong`（未达标用 `deferMaster=true` 延迟入账），否则按 `B × n^level`（上限 200）重新排入；重练答错 `level` 退 1 阶（最低 0）且间隔缩短 n 倍，单题单会话累计答错 `M+3` 次本轮止损；重练与常规题之间至少隔 1 道正常题，末尾排空可连续。重练/巩固题切到当前题面时重新洗牌选项，`QuestionPanel.vue` 渲染 `data-ui="requeueBadge"`「↺ 重练 / 巩固 级别/目标」。参数合法性由 `utils\storage\core.js: normalizeOpts()` 兜底（`requeueBase` 1–50 默认 6、`requeueMultiplier` 1–5 默认 2、`requeueMaxRetries` 1–5 默认 2、`requeueCollections` 白名单去重默认 `['wrongRemain']`，兼容旧 `requeueScope` 并回写派生值）。
   - **管理员用户搜索**：`stores/cloud.js` 的 `searchAdminUsers(kw, opts)`（`ADMIN_USER_SEARCH_LIMIT = 10`，请求 `GET /admin/users?kw=...&limit=10`；`limit=0` 用于刷新总数 `usersTotalAll`；序列号 `userSearchSeq` 防并发陈旧响应）、`clearAdminUserSearch()`、状态 `users / userSearchKw / usersTotal / usersTotalAll / usersHasMore / usersLoading`；`CloudPanel.vue` 的 `#caUserSearch` 输入 250ms 防抖、回车立即搜、清空按钮 `#caUserSearchClear`，`#cloudUserList` 仅在有关键词时展示搜索结果，`usersHasMore` 时提示共匹配 `usersTotal` 位仅显示前 N 位；旧后端未返回 `total/hasMore` 时前端按本地列表过滤兜底。搜索状态在创建用户、刷新列表和登出时同步维护。

## 四、常用命令

```powershell
cd _工具\前端
npm install            # 首次（或依赖变更时）；node_modules 不进部署仓库
npm run build          # 产物写入 _部署\quiz\（index.html + assets\）
npm test               # Vitest：jsdom + 假后端，10 个 spec 文件 / 241 个用例
```

日常不必单独跑 `npm run build`：`build_quiz.py --static` 会隐藏执行它，并在之后写
`_部署\quiz\config.js`（科目清单、`apiBase`、界面默认配置）。构建失败时 `--static` 直接报错返回，
不会留下半成品；应急回滚用 `build_quiz.py --static-legacy` 走旧单文件模板。
**注意：单独 `npm run build` 只刷新 `index.html + assets\`，`_部署\quiz\config.js` 仍是 `public\config.js` 那份空科目占位**——所以本地回归（`_local_preview_test.js`）和正式发布都必须走 `build_quiz.py --static`（或 `发布.ps1`，它内部会调用 `--static`），否则会误报 config.js 相关检查失败。
阿里云 ESA Pages 则由部署仓库根目录 `package.json` + `_工具\esa_build.mjs` 构建，避免直接清空
`quiz/config.js`。

`npm run dev` 只在单独调样式时用：`public\config.js` 是空科目占位，需要把 `_部署\quiz\config.js`
拷过来并把 `apiBase` 改成 `/api/cloud`，否则页面提示「当前没有已开放的题库科目」。
日常验收请直接用仓库根的 `启动刷题.cmd`（同源托管页面、题库与后端）。

## 五、测试

`tests\setup.js` 补 `matchMedia` / `clipboard` / `createObjectURL` / `confirm` 等桩；
`tests\helpers\fakeApi.js` 是一个假 `/api/cloud`（分页、索引、模考、标签、账号、记录、管理员），
`tests\helpers\harness.js` 负责每个用例重置 pinia、模块级缓存与全局 fetch；
`tests\helpers\quizTestProbes.js` 提供 `whenIdle/pendingPromises/autoSyncTick/autoSyncStateInfo/bankState/setKeywordRaw/setState` 等测试探针，
`tests\helpers\windowApi.js` 负责安装 / 清理旧调试接口 `window.__api`（仅测试使用，生产不再暴露）。

| 文件 | 覆盖 |
| --- | --- |
| `storage.spec.js` | `normalizeState` / `mergeStates` / `hasData`、旧键迁移、滚动快照、`last-subject` 读写与异常回退 |
| `render.spec.js` | 视图模型纯函数与富文本 AST 解析（`parseInline / tokenizeCode / parseRich`） |
| `quiz.spec.js` | 首屏与分页、判题/判题锁/填空判定、集合与标签筛选、预取、锚定、剩余题手动标星会话保留、切科记录最后科目 |
| `redo.spec.js` | 已判定/已显示答案的题翻回时清空重做；未处理草稿保留；解答题清空前归档 lastPick |
| `flows.spec.js` | 模式切换确认、题号跳转与跳转弹窗视图数据（含随机顺序 retRanList 下标题号/刷新回第一题/弹窗锚定）、模考交卷、备份导入导出、重置、界面配置、刷题设置/备份与同步弹窗流程、重新刷题 |
| `cloud.spec.js` | health 门禁、登录、同步、冲突三选一、管理员用户搜索/分页与旧后端兜底、自动备份 |
| `requeue.spec.js` | 错题间隔重练：多集合开关、答错入队/答对升阶/达标毕业、答错退阶与 ÷n、M+3 止损、间隔防扎堆、末尾排空、重练题重新洗牌、选项乱序与 `normalizeOpts` 兼容 |
| `diff.spec.js` | 选项乱序 / 重练洗牌与判分比对等纯函数 |
| `speech.spec.js` | 语音朗读相关逻辑 |
| `view.spec.js` | 挂载 QuizView：DOM 结构、模板事件（题卡/模考/弹窗）、RichText 代码高亮、ContextBar/q-dock/pager-note、快捷键、抽屉与浮层、设置菜单拆项（刷题设置 / 界面显示 / 备份与同步）、`#syncBtn` 手动同步图标、设置区下拉框 `.filter-select` 单层边框、测试 helper 安装/清理 `window.__api` |
| `contracts.spec.js` | 数据驱动的集合策略契约矩阵（基于 `COLLECTION_POLICIES` 自动展开：判题锁、选项乱序、会话保留、结束页进入/退回、「再刷一轮」范围与目标跳转） |
| `pipeline.spec.js` | 同步 AOP 答题管线生命周期、`before` 短路拦截、6 个内置切面插件单测与热插拔自定义插件集成用例 |

## 六、扩展指南：新增集合 / 编写答题插件

### 新增集合

1. 在 `domain\collections.js` 的 `COLLECTION_POLICIES` 新增一条冻结策略对象（字段说明与不变量见文件头注释：`keepOnAction`、`endPageOnLastNext`、`resetScope`、`redoTarget`、`isWrongCollection`、`useWrongSort`、`excludeMastered`、`queryMode`、`restoreRemainOnMissing`）。
2. 在 `utils\constants.js` 的 `COLL_NAME` 同步补充展示文案（与 `policy.label` 一致），并在 `FilterPanel.vue`（按需含 `PracticeSettingsDialog.vue`）加入下拉/多选选项。
3. 如需专属空池文案，在 `utils\render.js` 的 `emptyPoolLines()` 补充分支。
4. 运行 `npm test`：`tests\contracts.spec.js` 会自动把新集合纳入全部契约矩阵校验。

### 编写答题插件（同步 AOP）

内置插件固定注册顺序：`lock-guard` → `session-keep` → `requeue` → `wrong-book` → `persist` → `view-and-auto-next`。

- `before` / `after` 钩子必须保持**同步**（禁止 `async/await`）；异步副作用（定时器、语音、上传）仅在 `after` 末尾调度。
- 任意插件的 `before(ctx)` 返回 `false` 或置 `ctx.aborted = true`，管线立即短路中止，跳过核心变更与全部 `after`。
- 通过 `registerAnswerPlugin(plugin)`（或 `answerPipeline.use(plugin)`）热插拔挂载，返回注销函数：

```js
import { registerAnswerPlugin } from './stores/quiz.js';

const dispose = registerAnswerPlugin({
  name: 'streak-counter',
  after(ctx) {
    if (ctx.action !== 'judge' || typeof ctx.ok !== 'boolean') return;
    // 在此维护音效、连对统计等扩展逻辑，无需改动 stores/quiz.js
  },
});
// 需要卸载时调用 dispose()
```

改 `_工具\前端\` 之后至少要过：`npm test` → `..\自测\_local_preview_test.js` → `..\..\_工具\build_quiz.py --static`。
旧模板（`legacy\` + `quiz_spa_template.html`）的回滚路径由 `..\自测\_spa_test.js` 守着，仍须 `ALL PASSED`。
