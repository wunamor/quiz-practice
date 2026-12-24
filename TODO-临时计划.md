# TODO 临时计划：Vue `/quiz/` 三项体验优化

> 状态：**待执行**（2026-12-24 记录，仅方案，尚未改业务代码）。
> 完成后删除本文件，并同步更新 `AGENTS.md` / `README.md` 与前端文档。

## 范围与边界

- 只改 `期末考试\_工具\前端\` 与 `期末考试\_工具\build_quiz.py`，以及重新生成的 `_部署\index.html` / `_部署\quiz\` 产物。
- 不改单科 `刷题.html`、`_工具\前端\legacy\`、云端后端、题库结构。
- 所有写入限制在 `期末考试\` 内；发布（`发布.ps1` / push）需用户明确确认后再做。

---

## 一、访问根目录跳回上次答题的科目

### 目标

- 访问 `https://quiz.774822.xyz/` 且 URL 没有任何显式参数（无 `search`、无 `hash`）时，跳转到上次用于答题的科目：`/quiz/?subject=<key>`。
- 若 URL 显式带 `?subject=` 或其他查询参数 / hash，保留现有跳转逻辑，不覆盖用户输入。
- 记录只存浏览器 `localStorage`，**不进入 `st`、不参与备份/快照/云同步**；无记录或存储异常时回退 `/quiz/`。

### 现状

- `build_quiz.py` 生成根跳转页 `_部署\index.html`，脚本固定为 `location.replace("/quiz/" + location.search + location.hash)`，没有“上次科目”概念。
- 科目切换统一走 `stores\quiz.js` 的 `switchSubject(key, opts)`，成功调用 `writeSubjectUrl(key, ...)`。
- 本地预发布服务的 `/` 返回 302，不执行根静态 HTML，因此根跳转逻辑需对生成文件做静态断言，并在部署后用真实浏览器验证。

### 方案

1. `utils\constants.js`：新增本地键常量，例如 `export const LAST_SUBJECT_KEY = LS_PREFIX + 'last-subject';`（实际键 `xxtquiz::last-subject`）。
2. `utils\runtime.js`：新增 `readLastSubjectKey()` / `writeLastSubjectKey(key)`，读写 `LAST_SUBJECT_KEY`，`try/catch` 兜底；空值不写。
3. `stores\quiz.js` `switchSubject()`：确认 `subject` 存在并完成切换时调用 `writeLastSubjectKey(key)`（包括初始加载与 `same` 分支），确保记录的是最后一次实际使用的科目 key。
4. `build_quiz.py` 根跳转脚本改为：
   - 有 `location.search` 或 `location.hash`：保持 `location.replace("/quiz/" + location.search + location.hash)`；
   - 没有任何参数：读取 `localStorage['xxtquiz::last-subject']`，有值则 `location.replace("/quiz/?subject=" + encodeURIComponent(key))`，无值/异常则 `location.replace("/quiz/")`。
   - 保留 `meta refresh` 作为无 JS 兜底（仍指向 `/quiz/`）。
5. 测试与验证：
   - 单元测试：`readLastSubjectKey` / `writeLastSubjectKey` 正常读写及异常回退；`switchSubject()` 写入正确 key，且不改变 `st` / 同步状态。
   - 静态断言：生成的 `_部署\index.html` 包含两段分支逻辑与无记录回退。
   - 部署后真浏览器验证：选科后回根域名自动回到该科；显式 `?subject=` / hash 不被覆盖；清掉该键后回根落到 `/quiz/`。

---

## 二、剩余题手动加入错题集后当前会话内不消失

### 目标

在「剩余题」列表里，按 `S`、点星标或通过 `toggleWrongSet` 手动把当前题加入错题集后：

- 当前会话内该题仍在剩余题列表中，翻到别的题再翻回来仍然可见；
- 刷新浏览器后，该题按剩余题规则（已进错题集）从剩余题消失。

### 现状

- `stores\quiz.js` `poolList()` 的 `remain` 过滤：`sessionKeptHas(activeKey, id) || (!st.right[id] && !st.wrong[id])`。
- `markStar(q)` 只写 `st.wrong`，没有写入 `sessionKept`，所以加入错题集后当前题立即被过滤掉。
- 已有 `judge` / `judgeBlank` / `markByKey` 在 `remain` 时调用 `filters.sessionKeptAdd(...)`；`sessionKept` 是 `stores\filters.js` 的模块级 `Set`，不持久化。
- `resetQuizModuleForTest()` 目前未清空 `sessionKept`，新增测试需注意跨用例隔离。

### 方案

1. `stores\quiz.js` `markStar(q)`：判空后，若 `this.st.collection === 'remain'`，调用 `this.filters.sessionKeptAdd(this.activeKey, q.id)`。`toggleWrongSet`、`S` 快捷键、星标按钮都会走 `markStar`，无需重复加。
2. 不改变剩余题定义与服务器查询口径，不持久化 `sessionKept`。
3. 测试：
   - `tests\quiz.spec.js` 新增回归：进入剩余题 → 对当前题调用 `markStar` / `toggleWrongSet` → `poolList` 仍包含该题且当前题不被挤走 → 翻页再返回仍可见。
   - 模拟刷新（新建 store 或清空 `sessionKept` 后重新初始化）→ 该题从剩余题池消失，且剩余题查询 `exclude` 含该 id。
   - 为隔离用例，在测试夹具的 `resetQuizModuleForTest()` 或 `afterEach` 中调用 `useFiltersStore().clearAllSessionKept()`。

---

## 三、设置区下拉框去掉双层边框

### 目标

设置面板中「填空判定」`#cfgAnswerMode` 与「自动备份间隔」`#cfgSyncEvery` 只显示下拉框自身的一层边框；桌面端与手机端设置抽屉同步生效。

### 现状

- `components\FilterPanel.vue` 中两个下拉框外层都是 `label.chk`，而 `styles\legacy.css` 的 `.chk` 自带 `border`、`background`、圆角与内边距，内层 `select` 又有 `border` 和 `background`，形成双层框。
- 复选框 `#cfgDropWrong`、`#cfgAutoSync` 使用 `.chk` 是合理的，应保持不动。

### 方案

1. `FilterPanel.vue`：只把 `#cfgAnswerMode`、`#cfgSyncEvery` 外层标签从 `label.chk` 改成 `label.filter-select`，保留内部文字、`select` id/属性/事件与选项。
2. `styles\legacy.css`：新增 `.filter-select` 样式（如 `display:inline-flex;align-items:center;gap:6px;font-size:13px;color:var(--mut);cursor:pointer;white-space:nowrap;`），不设 `border` / `background` / 内边距，让内层 `select` 的单层边框生效。
3. 组件由桌面设置面板和移动端设置抽屉共用，改一处两端生效。
4. 测试：`tests\view.spec.js` 断言两个下拉框的父级 `label` 为 `.filter-select` 且不在 `.chk` 内；必要时补样式断言。部署后/本地预览在桌面与窄屏各目视确认一次。

---

## 四、涉及文件

| 文件 | 改动 |
| --- | --- |
| `_工具\前端\utils\constants.js` | 新增 `LAST_SUBJECT_KEY` |
| `_工具\前端\utils\runtime.js` | 新增本地最后科目读写函数 |
| `_工具\前端\stores\quiz.js` | `switchSubject` 写入最后科目；`markStar` 在剩余题时写 `sessionKept` |
| `_工具\前端\stores\filters.js` | 不改语义；测试隔离时使用 `clearAllSessionKept` |
| `_工具\前端\components\FilterPanel.vue` | 两个下拉框外层改用 `filter-select` |
| `_工具\前端\styles\legacy.css` | 新增 `.filter-select` 样式，不复用 `.chk` 边框 |
| `_工具\前端\tests\quiz.spec.js` | 剩余题手动加错题集后会话保留 / 刷新消失回归 |
| `_工具\前端\tests\view.spec.js` | 下拉框不再嵌套 `.chk`、外层为 `.filter-select` 断言 |
| `_工具\前端\tests\...`（runtime/store 相关） | 最后科目 key 读写与切换科目写入断言 |
| `_工具\build_quiz.py` | 根跳转页脚本改为：显式参数优先，否则读最后科目跳转 |
| `_部署\index.html` | 由 `build_quiz.py --static` 重建，不手改 |
| `_工具\自测\_local_preview_test.js` | 视需要增加根跳转页静态断言（或单独校验生成文件） |
| `AGENTS.md` / `README.md` / `_工具\前端\README.md`、`AGENTS.md` | 完成后更新行为说明与部署记录 |

---

## 五、执行顺序与验证

1. 先实现第 2、3 项（改动小、可独立回归），再实现第 1 项。
2. 补测试并运行：
   ```powershell
   cd D:\learn\school\school-zjpc\2026-第一学期-主线课程\期末考试\_工具\前端
   npm test
   ```
3. 本地预览与产物回归（隐藏窗口运行）：
   ```powershell
   node D:\learn\school\school-zjpc\2026-第一学期-主线课程\期末考试\_工具\自测\_local_preview_test.js
   ```
4. 重建静态与根跳转页：
   ```powershell
   cd D:\learn\school\school-zjpc\2026-第一学期-主线课程\期末考试\_工具
   & $py build_quiz.py --dir ..\题目\大数据分析 --static
   ```
   检查 `_部署\index.html` 的跳转脚本与 `_部署\quiz\` 产物。
5. 经用户明确确认后运行 `发布.ps1` 推送部署仓库，等待 ESA Pages 重建。
6. 线上验证：
   - 根域名访问自动回到上次科目；显式参数链接不被改写；无记录回退 `/quiz/`。
   - 剩余题中手动加错题集后翻页返回仍可见，刷新后消失。
   - 桌面端与手机端设置抽屉里两个下拉框均为单层边框。
7. 更新文档、勾选 TODO，并删除本临时文件。

---

## 六、发布注意

- `_工具\发布.ps1` 会递归同步 `.md`（排除 `_备份\`、`_部署\`、`_部署仓库\`、`_esa-build\`、`_工具\自测\` 等），本文件放在 `期末考试\` 根下会被一起扫进部署仓库。**推送前必须先删除本临时文件**（或经用户确认后单独调整发布排除规则）。
- 前端 `AGENTS.md` 要求：**未经用户明确确认，不要 push**。
- 本机 `local_preview_server.mjs` 对 `/` 返回 302，不执行 `_部署\index.html`，根跳转逻辑以部署后真实浏览器验证为准。
