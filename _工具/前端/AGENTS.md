# AGENTS.md — `_工具\前端\` 本地约定

> 上级手册见 [`..\..\AGENTS.md`](../../AGENTS.md)（仓库级铁律：**只在目标目录内写文件**）。
> 本文件只补 Vue 工程特有的规则；工程结构与命令见 [`README.md`](README.md)。

## 一、改动范围

- 本目录内的源码可以改；`_部署\` 是构建产物，**永远不要手改**，要改就改这里再 `npm run build`（或跑 `build_quiz.py --static`）。
- `legacy\` 是旧单文件 SPA 的模块，只随 `..\quiz_spa_template.html` 与 `build_quiz.py --static-legacy` 使用；**没有明确理由不要改**，改后要跑 `..\自测\_spa_test.js`。
- `node_modules\` 不提交、不发布；新增依赖前先确认必要，装完记得 `package.json` 的依赖范围。
- 本目录之外的任何写入（含临时脚本、日志、截图）先问用户。

## 二、必须守住的行为契约

1. **存储兼容优先于代码整洁**：`localStorage` 键名（`xxtquiz::<key>`、`::cloud`、`::snap::<slot>`、
   `::snapIndex`、`::filter-open::<key>`、`xxtquiz::last-subject`）、`st` 字段结构、旧中文键「只复制不删除」的迁移、
   备份 JSON 的 `app/subjectKey/state` 格式都不能变——线上已有用户存档。`xxtquiz::last-subject` 只存本机，
   **不进入 `st` / 备份 / 云同步**。
2. **`?subject=<key>` 链接不能变**；hash 路由只用于模式预设。
3. **`styles\legacy.css` 的 DOM 契约**：
   - `.settings-panel` 是 `display:contents`，`.search-wrap` / `.save-wrap` / `#filterFold` /
     `#cloudFold` / `#wrongBar` / `#stat` / `.hint` 必须是 `#settingsPanel` 的**直接子元素**；
     组件里不要为它们额外套壳。
   - `[hidden]{display:none!important}`，模块显隐靠 `body[data-ui-hide~="<key>"] [data-ui="<key>"]`，
     `data-ui` 属性要留在旧位置。
   - `.q-dock .nav-btn[data-a="next"]`、`.card-footer [data-a="star"]` 等按属性选择，题卡 HTML
     里的 `data-a` / `data-e` / `data-k` / `data-id` / `data-note` 一个都不能少。
4. **题卡、模考卡与上下文栏走结构化视图模型 + Vue 模板渲染（无 `v-html`）**：`utils\rich.js` 返回结构化 AST 交由 `components\RichText.vue` 渲染并自动转义，`utils\render.js` 只产出纯视图模型，`ContextBar / ExamPanel / QuestionPanel` 模板直绑事件（已无 `boxClick / boxInput / examClick`）。草稿输入框使用 `:value` 快照 + `@input` 只写 `st.notes`，确保「输入草稿不触发重绘、光标不被打断」。状态变更后必须调用 `quiz.syncView()`（等价旧 `render()`）才会刷新 `boxView / statText / context / progWidth`。
5. **非响应式缓存要配 tick**：模块级 `Map`/`Set`（catalog `runtimes`、filters `sessionKept`、
   cloud 同步元数据、quiz `tagPending`）不会让 Pinia getter 失效。已有 `runtimeTick` / `keptTick` /
   `metaTick` / `tagBusy`；再加这类缓存请照做，否则会出现「getter 返回旧结果」的假象。
6. **已处理题重做清理**：刷题模式进入题目时，若该题有 `done` 或 `revealed`，只清该题当前轮的
   `picks / done / revealed / notes`，不得清 `attempts / right / wrong`。同一题连续 `syncView()` 不能重复清理；
   只有翻题、刷新重进、切科/导入回到该题才清理。未提交草稿和半截选择必须保留。
7. **三项体验契约（2026-12-25）**：
   - `switchSubject()` 的同科分支与完成切换都写 `xxtquiz::last-subject`（`writeLastSubjectKey`）；根跳转页
     `_部署\index.html`（由 `build_quiz.py` 生成）有 `location.search || location.hash` 时原样转发 `/quiz/ + search + hash`，
     否则按该键跳 `/quiz/?subject=<encodeURIComponent(key)>`，无记录/异常回退 `/quiz/`，保留 `meta refresh`。
   - 「剩余题」手动加错题集经 `markStar(q)` 写 `filters.sessionKeptAdd(activeKey, q.id)`，当前会话内翻页返回仍可见，
     刷新后移出；`sessionKept` 不持久化，`resetQuizModuleForTest()` 清空它保证测试隔离。
   - 设置区 `#cfgAnswerMode` / `#cfgSyncEvery` 外层标签用 `.filter-select`（无边框/无背景），复选框
     `#cfgDropWrong` / `#cfgAutoSync` 保持 `.chk`；不要为下拉框重新套回 `.chk`。

## 三、命令（在本目录执行，全部隐藏窗口运行）

```powershell
npm test              # Vitest（jsdom + 假 /api/cloud）：必须全绿
npm run build         # 仅验证编译；⚠ 会用 public/config.js（subjects: []）覆盖 ..\..\_部署\quiz\config.js
```

> [!IMPORTANT]
> **更新 `_部署\quiz\` 后必须自动重建配置并重载本地预览**：
> 单独运行 `npm run build` 会用开发占位 `public\config.js`（`subjects: []`）覆盖 `_部署\quiz\config.js`，导致本地预览页一直卡在「筛选加载中...」且科目下拉为空、页面加载不出来。
> 凡是改动前端代码并需要更新 `_部署\quiz\` 时，**必须改用**（或紧接着运行）：
> ```powershell
> python -X utf8 ..\build_quiz.py --dir ..\..\题目\大数据分析 --static
> ```
> 让脚本在 `npm run build` 后自动重写完整的 `_部署\quiz\config.js`；若本地预览服务正在运行，随后提醒或触发其「重建前端并重载」（控制页 `http://127.0.0.1:8765/__local` 或终端按 `[B]`）。

回归顺序：`npm test` → `node ..\自测\_local_preview_test.js` → 若动了 `legacy\` 再跑 `node ..\自测\_spa_test.js`。

## 四、Element Plus 的用法边界

已配按需引入与深色变量（`styles\element-overrides.css`）。**题卡、选项、知识点胶囊、吸底栏、
快捷键、既有弹窗保持自实现**（沿用 legacy.css 结构）；新加的通用交互组件（下拉、气泡、轻提示等）
可以直接用 `el-*`。不要为了引入组件库而重写既有弹窗的 DOM 结构——那会同时打破 CSS 与回归断言。

## 五、发布

`_部署\` 变了不等于上线：推送要执行 `..\发布.ps1`（写 `_部署仓库\` 并 git push）。
**未经用户明确确认，不要 push。**
