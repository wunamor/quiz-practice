
## 任务：简答/填空自动比对与逐词对照按科目独立三档开关
- 状态：待确认
- 更新时间：2027-01-02 13:45
- 范围：`_工具/前端/utils/storage/core.js`、`_工具/前端/stores/settings.js`、`_工具/前端/stores/progress.js`、`_工具/前端/stores/view.js`、`_工具/前端/stores/quiz.js`、`_工具/前端/utils/quiz.js`、`_工具/前端/utils/render.js`、`_工具/前端/components/PracticeSettingsDialog.vue`、`_工具/前端/components/QuestionPanel.vue`、`_工具/前端/components/AiAskDialog.vue`、`_工具/前端/styles/question.css`、`_工具/前端/tests/`、`_部署/`

### 目标
- 在各科目独立 `st.opts` 中新增 `shortAnswerCheckMode`（`'off' | 'loose' | 'strict'`）与 `shortAnswerCheckModeAt`，绝不进入 `global-settings`；联动题卡与 AI 弹窗右侧面板；在设置弹窗与简答题操作栏提供快捷切换入口；保持 0 `v-html`、不动 `legacy/` 与原始数据、先不 push。

### 子任务
- [x] T-03.1 扩展存储层与 `settings` 隔离契约（依赖：无；产出：per-subject `shortAnswerCheckMode` 规范化、旧配置迁移、`mergeStates` 独立合并、从 `global-settings` 剔除；涉及路径：`_工具/前端/utils/storage/core.js`、`_工具/前端/stores/settings.js`、`_工具/前端/stores/progress.js`；验证：`storage.spec.js` 22/22 通过）
- [x] T-03.2 接入渲染管线、判题逻辑与 AI 弹窗联动（依赖：T-03.1；产出：`off`/`loose`/`strict` 行为与 `AiAskDialog` 联动；涉及路径：`_工具/前端/stores/view.js`、`_工具/前端/stores/quiz.js`、`_工具/前端/utils/render.js`、`_工具/前端/utils/quiz.js`、`_工具/前端/components/AiAskDialog.vue`；验证：`render.spec.js` 21/21 与 `view.spec.js` 60/60 通过）
- [x] T-03.3 新增设置弹窗与简答题卡片快捷切换入口及样式（依赖：T-03.2；产出：`#cfgShortAnswerCheckMode` 与 `.note-check-tabs`；涉及路径：`_工具/前端/components/PracticeSettingsDialog.vue`、`_工具/前端/components/QuestionPanel.vue`、`_工具/前端/styles/question.css`；验证：`view.spec.js` 60/60 通过）
- [x] T-03.4 补充单测并跑通全量测试、构建与本地预览回归（依赖：T-03.3；产出：新增单测与重建 `_部署/quiz/`；涉及路径：`_工具/前端/tests/`、`_部署/`；验证：16 文件 / 372 用例全部通过，`build_quiz.py --static` 退出码 0，`_local_preview_test.js` `ALL PASSED (43 checks)`）

### 当前进度
- 已完成：T-03.1～T-03.4 全部完成并验证通过
- 改动文件：`core.js`、`settings.js`、`progress.js`、`view.js`、`quiz.js`、`utils/quiz.js`、`render.js`、`AiAskDialog.vue`、`PracticeSettingsDialog.vue`、`QuestionPanel.vue`、`question.css`、`storage.spec.js`、`render.spec.js`、`view.spec.js`、`_部署/`
- 验证：`storage/render` 等 15 文件（312/312）+ `view.spec.js`（60/60）全部通过（合计 16 文件 / 372 用例）；`python -X utf8 _工具\build_quiz.py --static` 退出码 0；`node _工具\自测\_local_preview_test.js` `ALL PASSED (43 checks)`；全量源码 0 `v-html`
- 阻塞 / 待确认：待用户确认后清理 `TODO.md`

### 下一步
- 待用户确认是否满意（未 push）

## 任务：组件收敛与界面减负（MultiSelectDropdown / 清理冗余开关 / AnswerAnalysisView）
- 状态：待确认
- 更新时间：2027-01-02 14:20
- 范围：`_工具/前端/components/MultiSelectDropdown.vue`、`_工具/前端/components/AnswerAnalysisView.vue`、`_工具/前端/components/PracticeSettingsDialog.vue`、`_工具/前端/components/QuestionPanel.vue`、`_工具/前端/components/AiAskDialog.vue`、`_工具/前端/styles/dialogs.css`、`_工具/前端/styles/question.css`、`_工具/前端/tests/`、`_部署/`

### 目标
- 新增公共 `MultiSelectDropdown.vue` 替换「错题间隔重练」平铺复选框；移除简答题作答标题栏冗余三档开关（仅保留编辑/预览，统一在刷题设置配置）；新增公共 `AnswerAnalysisView.vue` 统一主答题页与 AI 弹窗右侧参考面板（含来源标记、答题建议与按科目开关的逐词对照）；保持 0 `v-html`、不动 `legacy/` 与原始数据、先不 push。

### 子任务
- [x] T-04.1 新增 `MultiSelectDropdown.vue` 并替换 `PracticeSettingsDialog.vue` 错题重练平铺复选框（依赖：无；产出：通用多选下拉组件与样式；涉及路径：`_工具/前端/components/MultiSelectDropdown.vue`、`_工具/前端/components/PracticeSettingsDialog.vue`、`_工具/前端/styles/dialogs.css`；验证：`components.spec.js` 5/5、`view.spec.js` 60/60 通过）
- [x] T-04.2 移除 `QuestionPanel.vue` 标题栏冗余三档快捷开关（依赖：无；产出：精简后的作答框标题栏；涉及路径：`_工具/前端/components/QuestionPanel.vue`、`_工具/前端/styles/question.css`；验证：`view.spec.js` 确认 `.note-check-tabs` 已移除且仅保留 `[编辑 | 预览]`）
- [x] T-04.3 新增 `AnswerAnalysisView.vue` 并统一接入 `QuestionPanel.vue` 与 `AiAskDialog.vue`（依赖：T-04.2；产出：统一答案解析与对照组件；涉及路径：`_工具/前端/components/AnswerAnalysisView.vue`、`_工具/前端/components/QuestionPanel.vue`、`_工具/前端/components/AiAskDialog.vue`、`_工具/前端/styles/dialogs.css`；验证：`components.spec.js`、`ai.spec.js` 23/23、`view.spec.js` 60/60 通过）
- [x] T-04.4 补充并更新单测，跑通全量测试、构建与本地预览回归（依赖：T-04.1、T-04.3；产出：完整单测与重建 `_部署/quiz/`；涉及路径：`_工具/前端/tests/`、`_部署/`；验证：17 文件 / 377 用例全部通过，`build_quiz.py --static` 退出码 0，`_local_preview_test.js` `ALL PASSED (43 checks)`）

### 当前进度
- 已完成：T-04.1～T-04.4 全部完成并验证通过
- 改动文件：`MultiSelectDropdown.vue`、`AnswerAnalysisView.vue`、`PracticeSettingsDialog.vue`、`QuestionPanel.vue`、`AiAskDialog.vue`、`dialogs.css`、`question.css`、`components.spec.js`、`view.spec.js`、`markdown.spec.js`、`ai.spec.js`、`_部署/`
- 验证：16 文件（354/354）+ `ai.spec.js`（23/23）全部通过（合计 17 文件 / 377 用例）；`python -X utf8 _工具\build_quiz.py --static` 退出码 0；`node _工具\自测\_local_preview_test.js` `ALL PASSED (43 checks)`（已清理后台进程）；全量源码 0 `v-html`
- 阻塞 / 待确认：待用户确认后清理 `TODO.md`

### 下一步
- 待用户确认是否满意（未 push）

## 任务：章节多选与简答题对照全科目集中管理
- 状态：待确认
- 更新时间：2027-01-02 14:36
- 范围：`_工具/前端/components/MultiSelectDropdown.vue`、`_工具/前端/components/FilterPanel.vue`、`_工具/前端/components/PracticeSettingsDialog.vue`、`_工具/前端/components/ShortAnswerCheckModal.vue`、`_工具/前端/components/StatsDialog.vue`、`_工具/前端/views/QuizView.vue`、`_工具/前端/stores/`、`_工具/前端/utils/`、`_工具/前端/styles/`、`_工具/前端/tests/`、`_部署/`

### 目标
- 筛选栏「章节」升级为复用 `MultiSelectDropdown.vue` 的多选下拉（严格控制触发器/面板宽度与省略号截断，兼容现有后端 API）；`global-settings` 新增 `shortAnswerCheckBySubject` 映射表并兼容回退旧 `shortAnswerCheckMode`；新增「管理全部科目」集中配置弹窗（两列表格 + 搜索 + 批量按钮 + 双向实时同步）。保持 0 `v-html`、不动 `legacy/` 与原始数据、先不 push。

### 子任务
- [x] T-05.1 扩展 `MultiSelectDropdown.vue` 面板宽度与长标签省略支持，并升级多章节筛选逻辑（依赖：无；产出：多章节存储/查询/过滤/渲染兼容逻辑与 `FilterPanel.vue` 改造；涉及路径：`MultiSelectDropdown.vue`、`FilterPanel.vue`、`StatsDialog.vue`、`core.js`、`quiz.js`、`render.js`、`tags.js`、`bank.js`、`jump.js`、`dialogs.css`；验证：`storage.spec.js` 22/22、`components.spec.js` 6/6、`flows.spec.js` 47/47、`view.spec.js` 61/61 通过）
- [x] T-05.2 在 `global-settings` 新增 `shortAnswerCheckBySubject` 并新增「管理全部科目」弹窗（依赖：无；产出：持久化映射、旧配置回退、`ShortAnswerCheckModal.vue` 与入口按钮；涉及路径：`core.js`、`settings.js`、`progress.js`、`quiz.js`、`ui.js`、`PracticeSettingsDialog.vue`、`ShortAnswerCheckModal.vue`、`QuizView.vue`、`dialogs.css`；验证：`storage.spec.js` 22/22 与 `view.spec.js` 61/61 通过）
- [x] T-05.3 补充并更新单测，跑通全量测试、构建与本地预览回归（依赖：T-05.1、T-05.2；产出：完整单测与重建 `_部署/quiz/`；涉及路径：`_工具/前端/tests/`、`_部署/`；验证：17 文件 / 379 用例全绿，`build_quiz.py --static` 退出码 0，`_local_preview_test.js` `ALL PASSED (43 checks)`）

### 当前进度
- 已完成：T-05.1～T-05.3 全部完成并验证通过
- 改动文件：`MultiSelectDropdown.vue`、`FilterPanel.vue`、`StatsDialog.vue`、`ShortAnswerCheckModal.vue`、`PracticeSettingsDialog.vue`、`QuizView.vue`、`core.js`、`quiz.js`、`render.js`、`settings.js`、`progress.js`、`tags.js`、`bank.js`、`jump.js`、`ui.js`、`dialogs.css`、`storage.spec.js`、`components.spec.js`、`markdown.spec.js`、`flows.spec.js`（回归）、`view.spec.js`、`_部署/`
- 验证：14 文件（258/258）+ `markdown/flows/view`（121/121），合计 17 文件 / 379 用例全部通过；`python -X utf8 _工具\build_quiz.py --static` 退出码 0；`node _工具\自测\_local_preview_test.js` `ALL PASSED (43 checks)`（已清理后台进程）；全量源码 0 `v-html`
- 阻塞 / 待确认：待用户确认后清理 `TODO.md`

### 下一步
- 待用户确认是否满意（未 push）

## 任务：清理题库解析中的内部录题备注
- 状态：待确认
- 更新时间：2027-01-02 15:00
- 范围：`题目/医学基础/数据/_自编题.json`、`题目/大数据分析/数据/_人工校对.json`、`题目/项目管理/数据/_自编题.json`、`题目/医学基础/00-复习计划.md`、`AGENTS.md`、三个科目的生成物

### 目标
- 从面向用户的 `explain` 解析正文中剥离拍照裁切、原页缺答案、内部题号等录题/校对备注，保留纯知识干货，溯源信息移入内部 `source_note` 字段，并补写仓库规范、重建受影响科目且跑通测试（不 push）。

### 子任务
- [x] T-06.1 修正可编辑题源（依赖：无；产出：清理后的解析与内部 source_note；涉及路径：`题目/医学基础/数据/_自编题.json`、`题目/大数据分析/数据/_人工校对.json`、`题目/项目管理/数据/_自编题.json`；验证：三份 JSON 解析通过，清理解的 8+2+1 题已写入 source_note）
- [x] T-06.2 重建受影响科目产物（依赖：T-06.1；产出：`医学基础`、`大数据分析`、`项目管理` 的 questions.json / 题库 md / 刷题.html；涉及路径：`题目/{医学基础,大数据分析,项目管理}/`；验证：`build_quiz.py --dir` 退出码 0，题量 13/337/290 与全部 ID 未变，生成物无 source_note 字段）
- [x] T-06.3 补充录题规范文档（依赖：无；产出：AGENTS.md 解析规范新增内部备注约定、医学基础复习计划同步口径；涉及路径：`AGENTS.md`、`题目/医学基础/00-复习计划.md`；验证：读取文档确认约定已写入）
- [x] T-06.4 回归测试与核验（依赖：T-06.1、T-06.2、T-06.3；产出：测试结果摘要；涉及路径：`_工具\前端\`、`_工具\自测\`；验证：`cmd.exe /c npm --prefix _工具\前端 test` 17 文件 / 379 用例全绿、`node _工具\自测\_local_preview_test.js` ALL PASSED (43 checks)、全库 explain 扫描无内部备注）

### 当前进度
- 已完成：T-06.1～T-06.4 全部完成并验证通过；清理医学基础 8 题、大数据分析 2 题、项目管理 1 题，共 11 题
- 改动文件：`题目/医学基础/数据/_自编题.json`、`题目/大数据分析/数据/_人工校对.json`、`题目/项目管理/数据/_自编题.json`、`题目/医学基础/00-复习计划.md`、`AGENTS.md`，以及三科目生成物（questions.json、题库 md、刷题.html）
- 验证：三科目构建退出码 0；快照对比题量与全部 ID 无变化；全库 explain 扫描无内部录题备注（剩余为知识性用词）；生成物无 source_note；`npm test` 17 passed / 379 passed；`_local_preview_test.js` ALL PASSED (43 checks)
- 阻塞 / 待确认：首轮 `npm test` 失败期间有其他会话并发修改 `core.js`/`progress.js`/测试文件，复跑已全绿；待用户确认后清理本任务区块

### 下一步
- 待用户确认是否满意（未 push）

## 任务：调整简答题自动对照默认回退策略（英语默认严格，其余默认关闭）
- 状态：待确认
- 更新时间：2027-01-02 14:54
- 范围：`_工具/前端/utils/storage/core.js`、`_工具/前端/stores/progress.js`、`_工具/前端/components/ShortAnswerCheckModal.vue`、`_工具/前端/tests/`、`_部署/`

### 目标
- 统一默认回退函数：未显式配置的英语科目（key 为 `english` 或名称含「英语」）默认 `'strict'`，其余所有科目默认 `'off'`；显式配置优先且表格与设置下拉复用同一函数；先不 push。

### 子任务
- [x] T-06.1 在 `core.js` 新增统一默认回退与解析函数，并接入 `progress.js` 与 `ShortAnswerCheckModal.vue`（依赖：无；产出：单一真源默认回退函数；涉及路径：`core.js`、`progress.js`、`ShortAnswerCheckModal.vue`；验证：`npm test` 17/17（379 用例）全绿）
- [x] T-06.2 更新/补充单测并跑通全量测试、构建与本地预览回归（依赖：T-06.1；产出：通过的全量单测与重建 `_部署/quiz/`；涉及路径：`_工具/前端/tests/`、`_部署/`；验证：`npm test` 17/17（379 用例）全绿，`build_quiz.py --static` 退出码 0，`_local_preview_test.js` `ALL PASSED (43 checks)`）

### 当前进度
- 已完成：T-06.1～T-06.2 全部完成并验证通过
- 改动文件：`core.js`、`progress.js`、`ShortAnswerCheckModal.vue`、`storage.spec.js`、`quiz.spec.js`、`redo.spec.js`、`view.spec.js`、`_部署/`
- 验证：`cmd.exe /c npm --prefix _工具\前端 test` → `17 passed (17) / 379 passed (379)`；`python -X utf8 _工具\build_quiz.py --static` → 退出码 0；`node _工具\自测\_local_preview_test.js` → `ALL PASSED (43 checks)`（已清理后台进程）
- 阻塞 / 待确认：待用户确认后清理 `TODO.md`

### 下一步
- 待用户确认是否满意（未 push）
