# `_工具\前端\` · 统一刷题页（Vue 3 工程）

这是线上 `/quiz/` 与 `_部署\quiz\` 的**当前实现**：把原来 5000 行的
`..\quiz_spa_template.html` 单文件 SPA 拆成 Vue 工程，行为、DOM 结构与存储口径保持不变。

## 一、技术栈与入口

| 部件 | 选择 | 说明 |
| --- | --- | --- |
| 框架 | Vue 3（`<script setup>`） | 全 JavaScript，不引入 TS |
| 构建 | Vite 6 | `base: '/quiz/'`，产物直接输出到 `..\..\_部署\quiz\` |
| 路由 | Vue Router（hash） | `/#/practice` 等只映射模式预设，科目仍走 `?subject=<key>` |
| 状态 | Pinia | `stores\` 下 9 个 store（catalog / progress / filters / ui / cloud / quiz / backup / exam / jump）+ 宿主桥 `quizHost.js`（非 store） |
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
├── views\QuizView.vue      页面装配、全局快捷键、焦点、resize/scroll/popstate、window.__api
├── components\             TopBar / SettingsPanel / FilterPanel / CloudPanel / ContextBar /
│                           QuestionPanel / ExamPanel + 8 个弹窗组件 + GearIcon
├── composables\useShortcuts.js  键盘处理（顺序照抄旧模板）
├── stores\                 见「三」的拆分说明：
│   ├── catalog / progress / filters / ui / cloud   叶子 store（cloud 含自动云同步，2026-12-24 从 quiz 下沉）
│   ├── quiz.js             主流程 + 门面（题库窗口 / 判题锁 / 导航 / 渲染管线 / 科目与重置编排）
│   ├── backup / exam / jump   2026-12-24 从 quiz.js 拆出的独立 store
│   └── quizHost.js         宿主桥：核心运行时注入能力闭包，供子 store 回调，避免静态循环依赖
├── utils\                  constants / quiz / render / rich / backup / runtime / uiConfig / format
│   └── storage\            core / local / cloud / hybrid（从 legacy 模块改成 ESM，逻辑未变）
├── styles\legacy.css       旧 SPA 的深色主题（从 quiz_spa_template.html 抽出，勿随意改结构）
├── styles\element-overrides.css  Element Plus 变量对齐旧主题
├── legacy\                 旧单文件模板用的 6 个前端模块（quiz_spa_template.html + --static-legacy 仍依赖）
└── tests\                  Vitest 用例（见下）
```

## 三、状态与渲染约定（改动前必读）

1. **`stores\quiz.js` 是主流程与门面**：题库分页窗口、锚定恢复、判题锁、集合/筛选、渲染管线（含 `renderExamView` / `examClick` / `jumpView` 编排）、科目切换与重置都在这里。
   2026-12-24 已把四类职责拆到独立 store，`quiz.js` 保留**同名转发 getter/action 门面**，组件与 `window.__api` 的调用面不变：
   - **自动云同步 → `cloud.js`**（`applyAutoSync/stopAutoSyncTimer/triggerAutoSyncNow/handleAutoSyncDone/autoSyncTick/autoSyncStateInfo` + `autoSync` 运行态 + 模块级 `autoTimer`）。cloud 已持有 catalog/progress/ui，**零宿主依赖**。
   - **备份与本地快照 → `backup.js`**（`buildRecordText/parseRecordText/recordAction/openRecordModal/restoreSnapshot` + `recordSnaps/recordText/recordMsg/recordMsgCls`）。
   - **全真模考 → `exam.js`**（组卷/补拉/计分 + `examQuestions/examMeta` + `examController/examPromise/examMap/examSalt`）。
   - **题号跳转 → `jump.js`**（全量索引/网格分页/定位 + `jump` 态 + `jumpReqId/jumpPromise/jumpRequestedKey`）。
   **依赖方向（单向、无静态环）**：`quiz → {cloud, backup, exam, jump}`；`backup/exam/jump → quizHost 运行时闭包`；`jump → exam`（模考分支）。子 store **绝不 import quiz.js**。
   **宿主桥约定**：`quiz.js` 在 `bootstrap/switchSubject` 及转调子 store 的门面里调用 `ensureQuizHost()`，把 `save/syncView/resetView/buildBankQuery/ensureWindowAt/wrongIdsFor/remainExcludeForQuery/getPoolList/getBank/focusEl/applyImportedState/cancelExamLoad/resetExamState/invalidateJumpIndex` 等能力闭包注入 `quizHost.js`（沿用 `setCloudHooks` 风格）；子 store 用 `getQuizHost()` 取用，**绑定幂等且不只在 bootstrap**，防止单测跳过 bootstrap 时宿主为空。
   非响应式资源各自暴露 `pendingList()` 供 `quiz.pendingPromises()` 聚合，并由 `resetExamForTest()/resetJumpForTest()` 清理，`resetQuizModuleForTest()` 末尾统一调用（函数名/位置不变，测试零改动）。
2. **题卡 HTML 由 `utils\render.js` 生成**，`#box` 用 `v-html` 输出，点击/输入统一事件委托到
   `quiz.boxClick / boxInput`。原因：`styles\legacy.css` 与旧回归断言都盯着这些类名与层级，
   改成模板渲染极易走样；同时**草稿输入不能触发重绘**，否则打字时光标会被打断。
   因此 `boxHtml / statText / contextHtml / progWidth` 是 store 状态，由 `syncView()`
   （等价旧 `render()`）在动作后显式刷新。
3. **非响应式资源要配 tick**：模块级 `Map`/`Set`（科目 runtime、会话保留集、云同步元数据、标签请求）
   不会让 Pinia getter 失效。已分别用 `catalog.runtimeTick`、`filters.keptTick`、
   `cloud.metaTick`、`quiz.tagBusy` 顶住；新增这类缓存时请照同一模式加 tick，否则会复现
   「poolList 缓存了旧结果」那类难查 bug。
4. **DOM 契约**：`.settings-panel` 是 `display:contents`，其子元素（`.search-wrap`、`.save-wrap`、
   `#filterFold`、`#cloudFold`、`#wrongBar`、`#stat`、`.hint`）必须是 `#settingsPanel` 的**直接子元素**；
   `[hidden]{display:none!important}`；模块显隐靠 `body[data-ui-hide~="<key>"] [data-ui="<key>"]`。
5. **存储兼容是硬要求**：`localStorage` 键（`xxtquiz::<key>`、`::cloud`、`::snap::<slot>`、
   `::snapIndex`、`::filter-open::<key>`）、`st` 结构、旧中文键迁移、备份格式、`?subject=<key>` 链接都不能变。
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

## 四、常用命令

```powershell
cd _工具\前端
npm install            # 首次（或依赖变更时）；node_modules 不进部署仓库
npm run build          # 产物写入 _部署\quiz\（index.html + assets\）
npm test               # Vitest：jsdom + 假后端，7 个 spec 文件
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
`tests\helpers\harness.js` 负责每个用例重置 pinia、模块级缓存与全局 fetch。

| 文件 | 覆盖 |
| --- | --- |
| `storage.spec.js` | `normalizeState` / `mergeStates` / `hasData`、旧键迁移、滚动快照 |
| `render.spec.js` | 题卡、状态卡、完成卡、模考、题号网格、统计弹窗的 HTML 结构 |
| `quiz.spec.js` | 首屏与分页、判题/判题锁/填空判定、集合与标签筛选、预取、锚定 |
| `redo.spec.js` | 已判定/已显示答案的题翻回时清空重做；未处理草稿保留；解答题清空前归档 lastPick |
| `flows.spec.js` | 模式切换确认、题号跳转（含随机顺序 retRanList 下标题号/刷新回第一题/弹窗锚定）、模考交卷、备份导入导出、重置、界面配置 |
| `cloud.spec.js` | health 门禁、登录、同步、冲突三选一、管理员、自动备份 |
| `view.spec.js` | 挂载 QuizView：DOM 结构、事件委托、快捷键、抽屉与浮层、弹窗 |

改 `_工具\前端\` 之后至少要过：`npm test` → `..\自测\_local_preview_test.js` → `..\..\_工具\build_quiz.py --static`。
旧模板（`legacy\` + `quiz_spa_template.html`）的回滚路径由 `..\自测\_spa_test.js` 守着，仍须 `ALL PASSED`。
