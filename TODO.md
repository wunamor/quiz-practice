# TODO

## 任务：接入《形势与政策》练习题题库（先不生成解析）
- 状态：已完成（已补充全部 274 题 AI整理解析并部署线上）
- 更新时间：2026-12-27 18:05
- 范围：`期末考试\题目\形势与政策\`、`期末考试\题目\_科目索引.json`、`期末考试\_工具\build_quiz.py`、`期末考试\_工具\自测\_local_preview_test.js`、`期末考试\_部署\`、`期末考试\_部署仓库\`、VPS MySQL

### 目标
- 把 `形式与政策\2026年秋季“形势与政策”课练习题-学生用(1).docx` 的 274 道客观题整理为 `形势与政策`（`xingshi-policy`）题库并接入 `/quiz/` 本地构建与线上发布，题目暂不生成解析。

### 子任务
- [x] T-01.1 让 `build_quiz.py` 支持 `_自编题.json` 顶层 `autoExplain: false` 跳过自动解析（依赖：无；产出：`_工具\build_quiz.py` 改动；验证：`build_quiz.py --dir 自测` 默认行为不变；涉及路径：`_工具\build_quiz.py`）
- [x] T-01.2 注册科目并生成题源 JSON 与科目说明（依赖：无；产出：`_科目索引.json` 新条目、`题目\形势与政策\数据\_自编题.json`、`00-复习计划.md`；验证：题源 274 题/96 单选/79 多选/99 判断、无 explain、无重复、答案合法；涉及路径：`题目\_科目索引.json`、`题目\形势与政策\`）
- [x] T-01.3 构建题库并生成考纲标签（依赖：T-01.1、T-01.2；产出：`_考纲标签.json`、`questions.json`、4 个题库 md、`刷题.html`；验证：questions.json 274 题、explain 全空、标签覆盖 274 题；涉及路径：`题目\形势与政策\`）
- [x] T-01.4 回归验证与静态产物重建（依赖：T-01.3；产出：`_local_preview_test.js` 新科目断言、`_部署\quiz\` 与 `_部署\index.html` 重建；验证：`npm test`、`build_quiz.py --static`、`_local_preview_test.js` 全过；涉及路径：`_工具\自测\_local_preview_test.js`、`_部署\`）
- [x] T-01.5 线上导入 MySQL 与发布 `_部署仓库`（依赖：T-01.4；产出：VPS `subjects`/`questions` 入库 `xingshi-policy` 274 题、`_部署仓库` 推送 GitHub）
- [x] T-01.6 为全部 274 题独立作答并补充高质量解析（依赖：T-01.5；产出：`_自编题.json` 274 条 `AI整理` 解析、`questions.json`、题库 md、`刷题.html`、更新 `_local_preview_test.js` 并重新部署线上）

### 当前进度
- 已完成：
  - 题源核验：与原 docx 交叉比对 274/274（单选 96 / 多选 79 / 判断 99），`答案：` 出现 274 次、0 顺序/值不一致、0 题干缺失、0 合并/空选项、专题六多选第 4 题已补齐。
  - T-01.1：`build_quiz.py` 支持 `_自编题.json` 顶层 `autoExplain: false`，仅跳过自动补解析，不改变默认行为。
  - T-01.2：注册 `xingshi-policy`（名称/目录 `形势与政策`、order 100、active）；生成 274 题 `_自编题.json`（无 explain、`autoExplain:false`）与 `00-复习计划.md`。
  - T-01.3：已生成 `_考纲标签.json`（6 章 / 18 知识点 / 274 题映射）、`questions.json`（274 题、`explain` 与 `explainSource` 全空、`answerSource` 全部「练习题答案」）、4 个题库 md 与 `刷题.html`。
  - T-01.4：重建 `_部署\quiz\`（`config.js` 含 `xingshi-policy`）与 `_部署\index.html`；全套回归通过。
  - T-01.5：VPS 备份 `/opt/quiz-cloud/backup/xingshi-20261227/_科目索引.json` 后上传注册表与题库，导入 MySQL 成功（`xingshi-policy` 新增 274 / 6 章 18 知识点 / `version=1`），其他科目均跳过。
- 验证：
  - `build_quiz.py --dir 自测` ExitCode 0（单选7/判断2/多选1/简答1，人工补充10/无解析1）。
  - 前端 `npm test`：7 files / 160 tests passed。
  - `node _工具\自测\_local_preview_test.js`：ALL PASSED (42 checks)。
  - `node _工具\自测\_cloud_test.js`：passed；`node 云端存储\自测\api_test.js`：ALL PASSED (283 checks)。
  - 原 docx 交叉核对：274/274 一致，0 异常。
  - T-01.6：剥离原答案后按 6 专题并行独立作答并 `search_web` 核验官方表述/数据（平均 153.9 字/题，94–243 字，96 道单选全部逐字点名所有错误选项，0 禁词、0 质量门错误、保留全部 274 题原练习题标答并在解析内说明 `t4-judge-4` 等口径差异）。
- 阻塞 / 待确认：暂无。

### 下一步
- 已全部完成并部署线上。
