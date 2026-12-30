# AGENTS.md — `期末考试\` 工作手册

> 面向在本目录里干活的编码代理（opencode / DSH / 其它）。第一次进来**先读这份文件再读代码**。
> 仓库级约定见 [`..\AGENTS.md`](../AGENTS.md)（**只允许在目标目录内写文件**），本文件不覆盖它，只补充细节。

> [!IMPORTANT]
> **最高优先级硬约束：严禁选项字母与位置指代（默认开启选项乱序）**
> 前端默认打乱客观题选项顺序（`optShuffleEnabled = true`），**不引入占位符机制**。因此在新增、录入或修改任何题目与解析时：
> 1. **解析正文（`explain`）**：严禁出现 `A项`、`选项B`、`选C`、`（D）`、`A、B`、`A“…”` 或裸字母指代；引用正确项或干扰项必须直接引用选项的连续原词（单字加引号），由 `build_quiz.py: validate_ai_explains()` 硬校验拦截。
> 2. **选项正文（`options[].text`）**：严禁出现 `A 和 B`、`以上都是`、`以上都不是`、`以上皆是`、`上述/下列/前两项` 等依赖顺序或字母的文案；录入前直接改写为不依赖顺序的具体陈述（如 `担保和公债`、`同时涵盖……`、`三者皆非`）。
> 3. **同步口径**：更新云端题库时，建议全量打包同步所有 `active` 科目的 `questions.json`、`_考纲标签.json` 与 `_科目索引.json`（gzip 压缩后约 0.44 MB，不传原始抓取大文件与 `planned` 科目），导入脚本按 `content_hash` 跳过未变更题目。
> 细则见下文 [九、AI 题目解析编写规范](#九ai-题目解析编写规范)。

---

## 〇、30 秒背景

这是 2026 第一学期的**期末复习中枢**：按科目分目录，把超星学习通的日常作业原题抓下来，
生成题库 Markdown + 一个纯本地刷题网页（`刷题.html`）。目前 **7 门 active 科目** 已接入统一 `/quiz/` 并导入线上云端题库：
**大数据分析**（bigdata 337）、**MySQL数据库**（mysql 158）、**项目管理**（project-mgmt 307）、**英语**（english 39）、
**习近平经济思想概论**（xi-econ 674）、**形势与政策**（xingshi-policy 274）、**医学基础**（medical-basics 13）；
其余 4 门（`ai` 人工智能、`digital-ops` 数字化生产运作管理、`digital-marketing` 数字营销、`research-design` 科研设计）仍为 planned，只有 `00-复习计划.md` 占位。

- 考试结构（大数据分析）：60 单选×1 + 5 多选×2 + 10 判断×1 + 5 阅读程序×4 = 100 分。
- 已提取并按考纲清理：**337 道题**（单选 190 / 判断 65 / 简答 28 / 填空 29 / 多选 25；答案来源：正确答案 190、我的答案 110、人工校对 36、原页无答案 1；解析来源：原页解析 189、人工补充 110、AI整理 38）+ **43 个章节任务点视频**（10小时14分）。
- 英语：按 `题目\英语\README.txt` 的考试范围录入 **39 道题**（填空 26 / 简答 13；Unit 1、2、5，其中 Unit 2 最后两句翻译与 Unit 5 第 10 题完形填空不考）；题源是手工整理的 `数据\_自编题.json`（无学习通页面，`build_quiz.py` 支持该模式独立构建），参考答案标 `PPT答案`、解析标 `AI整理`（非官方），映射 3 章 `u1/u2/u5` 与 6 个知识点（`uN-cloze` 完形填空、`uN-trans` 翻译）。本地 `刷题.html` 与 `questions.json` 已生成，`_科目索引.json` 中 `english` 已 active；已导入 MySQL 并发布线上（`/api/cloud/subjects` 显示 `english 39`）。
- 习近平经济思想概论：15 章作业 **620 题**（单选 320 / 判断 150 / 多选 150，答案来源全部「正确答案」）+ 教材课后思考补充 **54 道简答题**（答案来源 AI整理），现共 **674 题**；解析来源全部 AI整理（674），由 `数据\_人工校对.json` 的 overrides 与 `_自编题.json` 维护，非教材原文；按课程目录映射 15 章 `c01`–`c15`、15 个知识点 `p01`–`p15`；15 章答案页为 60–70 分提交后抓取。2026-12-22 按质量门口径重写 383 条解析（全部 320 道单选 + 54 道原为题干子串的判断 + 9 道错题缺明确错因词的判断），构建时对 AI 整理自动校验。
- MySQL数据库：**158 题**（单选 127 / 填空 31；来自 `数据库原理及应用复习.docx` 128 题 + `数据库9-数据库查询复习文件.docx` 30 题；答案来源统一 `复习题答案`，解析来源统一 AI整理 158，已通过质量门），8 章 `ch1/ch2/ch4/ch5/ch6/ch7/ch8/ch9`、8 个知识点 `<chN>-review`；`_自编题.json` 为唯一手写题源。
- 项目管理：**307 题**（单选 145 / 多选 58 / 判断 68 / 简答 34 / 填空 2；教材第 1~7 章 157 题 + PPT 疑问题 25 题 + 补充题库 125 题；答案来源：原有 182 题 `AI整理（非官方）`、补充 125 题 `补充题答案`，解析来源统一 AI整理 307，已通过质量门），9 章 / 24 知识点（`ch1`~`ch7` + `yq` + `supp`）。
- 形势与政策：**274 题**（单选 96 / 多选 79 / 判断 99；答案来源 `练习题答案`，解析来源 AI整理 274），6 章 / 18 知识点（`t1`~`t6`）。
- 医学基础：**13 道重点简答题**（答案来源 `教材整理`，解析来源 AI整理 13），4 章 / 4 知识点。

---

## 一、目录结构（★ = 手写文档，改它要做局部修改；◇ = 生成物，**永远不要手改**）

```
期末考试\
├── AGENTS.md                    ← 本文件
├── README.md                    ← 面向人的使用手册（抓取三步 + 刷题说明）
├── 启动刷题.cmd                 ★双击启动本地预发布预览（新版 /quiz/ + 本地题库；默认代理线上云账号，--local-cloud 纯内存）
├── _模板\00-复习计划.md          新科目复制这个起步
├── _工具\                       所有脚本只放这里
│   ├── 提取学习通作业.js        浏览器 Console 用：抓作业/试卷页 → 导出 JSON（主用）
│   ├── loader-作业.js           旧版抓取器（同类，保留备查）
│   ├── loader-章节并导出.js     旧版章节抓取器（保留备查）
│   ├── _inject_cards.js         浏览器 Console 用：抓章节任务点里的视频清单
│   ├── fetch_xxt.py             备用：带 Cookie 的命令行抓取器（没在真账号上验证过）
│   ├── build_quiz.py            ★核心：JSON → 题库 md + 刷题.html（模板在 quiz_template.html）
│   ├── quiz_html_parser.py      结构化解学习通原始 HTML 的 .questionLi（题干/选项/答案/解析）
│   ├── quiz_template.html       单科刷题页模板（含 /*@@INCLUDE:xxx.js@@*/ 前端模块占位符）
│   ├── quiz_spa_template.html   ★旧版统一多科目单页模板（`--static-legacy` 应急回滚用，现行实现见 前端\）
│   ├── local_preview_server.mjs  ★本地预发布预览服务（本地题库 + 托管 _部署\quiz 构建产物并把 config.js 的 apiBase 改成同源；非 /subjects 的 /api/cloud/* 默认透明代理线上云同步并改写 Cookie，--local-cloud 切纯内存测试账号；/__local 控制页与 R/B/S/O/Q 快捷键）
│   ├── quiz_server.py           旧单科离线页本地服务（兼容保留，不再作为启动入口）
│   ├── 前端\                    ★统一 /quiz/ 的 Vue 3 + Vite 工程（layouts/views/components/stores/utils/apis/routers/styles/tests）；`stores\` = 12 个 store（catalog/progress/filters/ui/cloud/quiz + 2026-12-24 起分阶段拆出的 bank/tags/backup/exam/jump/view）+ 宿主桥 quizHost（详见 前端\README.md）
│   │   └── legacy\              旧单文件 SPA 的 6 个模块（bank / storage-core / storage-local / storage-cloud / storage-hybrid / cloud-ui），供 quiz_spa_template.html 内联
│   ├── build_videos.py          JSON → 05-视频清单.md
│   ├── 生成科目计划.py          批量生成各科目 00-复习计划.md
│   ├── 发布.ps1                 重建 `_部署\` 树（根跳转页 + `quiz\index.html`）并同步白名单文件到 `_部署仓库\`
│   └── 自测\                    回归用；里面的 md/html/json 都是 `--dir 自测` 的输出，可随便删
│       ├── 数据\样本.json       12 道原始题的假导出数据（去重后 11 题），锁住解析规则
│       ├── _ui_test.js          假 DOM 跑 刷题.html 的交互逻辑
│       ├── _spa_test.js         假 DOM 跑**旧版**统一单页（`--static-legacy` 回滚路径）：分页、切科、模考、云同步、知识点胶囊/搜索、统计弹窗、筛选折叠、题号跳转、快捷键、备份
│       ├── _cloud_test.js       前端存储模块单元测试（不启动浏览器）
│       └── _local_preview_test.js 启动「启动刷题.cmd --port 0 --local-cloud」校验本地预览页/构建产物/题库/标签/模考/纯内存云（43 checks）
├── 云端存储\                    ★云同步后端（VPS Node.js + OpenResty + MySQL，用法见 云端存储\说明.md）
│   ├── index.js                 Node.js HTTP 服务入口；直接 `node index.js` 监听 HOST:PORT（默认 127.0.0.1:8787）
│   ├── lib\                     errors / auth / db / repository / service / app（含 CORS 白名单与 OPTIONS 预检）
│   ├── sql\init.sql             建表脚本（幂等：用户/会话/记录/邀请码 + subjects/questions）
│   ├── scripts\import_questions.mjs  把各科 数据\questions.json 导入 MySQL 并迁移旧中文科目记录
│   ├── .env.example             环境变量名示例（不含真实值）
│   └── 自测\                    memory-repository.js + api_test.js（不连 MySQL）
├── _部署\index.html             ◇ 跳转页：保留 ?subject= / hash 跳转到 /quiz/；无参数时按本机 xxtquiz::last-subject 跳回上次科目，异常回退 /quiz/
├── _部署\quiz\                  ◇ `build_quiz.py --static` 跑 Vue 工程（`npm run build`）产出的统一单页应用：`index.html` + `assets\` + `config.js`（科目清单 / apiBase / 界面配置）
├── _部署仓库\                   发布脚本同步的目标 git 仓库（实际部署从这里 push）
├── 题目\                        ★各科题库统一放这里，一科一个目录
│   ├── _科目索引.json           ★唯一科目注册表（稳定 key / 中文名 / 排序 / active|planned）
│   ├── 大数据分析\
│   │   ├── 数据\                学习通导出的原始 JSON + 中间产物
│   │   │   ├── 大数据分析-作业.json      4.5MB，**唯一原始题源，别删**
│   │   │   ├── 大数据分析-章节.json      章节目录页文本
│   │   │   ├── 大数据分析-章节视频.json  43 个视频的结构化清单
│   │   │   ├── _章节html.html/_章节小节.json/_章节文本.txt  可重解析的中间件
│   │   │   ├── _人工校对.json           人工剔除 13 题、35 题客观题校对与旧 ID 别名
│   │   │   └── questions.json ◇         题目中间态（含 sources/rawId/explain/explainSource）
│   │   ├── 00-考试要求与复习指南.md  ★ 先看这个：考纲拆解 + 三轮复习法 + 视频优先级
│   │   ├── 01-阅读程序题-模板与练法.md ★ 20 分大题的答题模板 + 6 个逐行注释样例
│   │   ├── 01-单选题题库.md  ◇   ├── 02-多选题题库.md  ◇
│   │   ├── 03-判断题题库.md  ◇   ├── 04-主观题与其他.md ◇
│   │   ├── 05-视频清单.md    ◇   ├── 刷题.html         ◇
│   │   └── 练习\阅读程序样例.py     11 道阅读程序例题（先手写预测再运行对照）；例1–3 纯标准库，
│   │                              例4+ 需 pandas/numpy，例10–11 需 matplotlib（`pip install pandas numpy matplotlib`）
│   ├── 习近平经济思想概论\
│   │   ├── 数据\                 xxt-习近平经济思想概论-作业.json（15 章原始题源，别删）
│   │   │                         + _考纲标签.json（15 章/15 知识点/620 题映射）
│   │   │                         + _人工校对.json（620 题解析重写，explainSource=AI整理）+ questions.json ◇
│   │   └── 01-单选题题库.md ～ 04-主观题与其他.md、刷题.html ◇（生成物）
│   ├── 英语\
│   │   ├── 数据\                 _自编题.json（39 题唯一手动题源，无学习通原始页，别删）
│   │   │                         + _考纲标签.json（3 章 u1/u2/u5 / 6 知识点 / 39 题映射）
│   │   │                         + questions.json ◇（答案来源 PPT答案、解析来源 AI整理）
│   │   ├── 00-复习计划.md        ★ 含考试范围与题源说明
│   │   └── 01~04 题库 md、刷题.html ◇（生成物；客观题 md 为空表头）
│   ├── MySQL数据库\                158 题（单选 127 / 填空 31，8 章 / 8 知识点，AI整理解析 158）
│   ├── 项目管理\                   307 题（单选 145 / 多选 58 / 判断 68 / 简答 34 / 填空 2，9 章 / 24 知识点，AI整理解析 307）
│   ├── 形势与政策\                 274 题（单选 96 / 多选 79 / 判断 99，6 章 / 18 知识点，AI整理解析 274）
│   ├── 医学基础\                   13 题（4 章 / 4 知识点，AI整理解析 13）
│   └── 人工智能\ 数字化生产运作管理\ 数字营销\ 科研设计\   （planned，各只有 00-复习计划.md）
```

命名约定：`00-` 必读、`01~` 往后要练、`_` 开头是工具/中间件、`数据\` 是中间产物。

---

## 二、运行环境（**别装东西，别改 PATH**）

- **Python**：用捆绑版，脚本只用标准库（json/re/html/collections/os/argparse），**无第三方依赖**。
  ```powershell
  $py = "C:\Users\Study\.dsh\dsh-runtimes\dsh-primary-runtime\dependencies\python\python.exe"
  ```
  系统里另有 python 也可以，行为一致。
- **Node**：`node`（v24）在 PATH 里，用于跑 `_ui_test.js` / `_spa_test.js` / `_cloud_test.js` / `_local_preview_test.js` / 云端后端 `api_test.js`，也是 `启动刷题.cmd` 本地预览服务的运行时。
- **npm**：统一 `/quiz/` 已是 `_工具\前端\` 的 Vue 3 工程（见 `_工具\前端\README.md`）。`node_modules` 已在该目录装好；`build_quiz.py --static` 会隐藏调用 `npm run build`，构建失败即报错不产出半成品。依赖变更时才需要 `npm install`（不新增全局包、不改 PATH）。
- 控制台中文乱码是 PowerShell 代码页问题，**文件本身是 UTF-8，没问题**；脚本内部已 `sys.stdout.reconfigure(encoding='utf-8')`。

常用命令（在 `_工具\` 下执行）：

```powershell
& $py build_quiz.py   --dir ..\题目\大数据分析      # 重新生成 4 个题库 md + 刷题.html + 数据\questions.json
& $py build_quiz.py   --dir ..\题目\大数据分析 --static   # 重建统一 /quiz/：跑 前端\ 的 npm run build 写 _部署\quiz\（index.html+assets+config.js）与根跳转页
& $py build_quiz.py   --dir ..\题目\大数据分析 --static-legacy  # 应急回滚：改用旧 quiz_spa_template.html 单文件内联
& $py build_videos.py --dir ..\题目\大数据分析      # 重新生成 05-视频清单.md
& $py build_quiz.py   --dir ..\题目\大数据分析 --dump-sample 作业-04   # 打印某页原始可见文本，调正则用
& $py build_quiz.py   --dir 自测               # 解析器回归：必须得到 单选7 / 判断2 / 多选1 / 简答1
& $py build_quiz.py   --preview                # 重新生成 _模板\刷题模板案例.html
node 自测\_ui_test.js                          # 单科模板交互回归：必须「全部通过」
node 自测\_spa_test.js                         # 旧版统一单页（--static-legacy 路径）回归：必须 ALL PASSED
node 自测\_cloud_test.js                       # 前端存储模块回归：必须「ALL PASSED」
node 自测\_local_preview_test.js               # 本地预发布预览回归：真实启动 启动刷题.cmd --port 0 --local-cloud，必须 ALL PASSED（43 checks）
cd 前端; npm test                              # 统一 /quiz/ 的 Vue 工程回归（Vitest + jsdom + 假 /api/cloud）：必须全部 passed
cd 前端; npm run build                         # 仅验证 Vite 编译（⚠ 会用空占位 public\config.js 覆盖 _部署\quiz\config.js，不能替代 --static！）
cd ..\云端存储; node 自测\api_test.js          # 云端后端接口回归（内存仓库，不连 MySQL）
cd ..\云端存储; node scripts\import_questions.mjs  # 真实 MySQL 导入各科题库（需 .env 与 subjects/questions 表）
```

> [!IMPORTANT]
> **构建 `_部署\quiz\` 后必须补写 `config.js` 并重载本地预览**：
> 单独执行 `npm run build` 会把 `前端\public\config.js`（`subjects: []`）拷到 `_部署\quiz\config.js`，导致刷题页卡在「筛选加载中...」、科目下拉为空。
> 每次更新前端并构建到 `_部署\quiz\` 后，**必须**改走（或补跑）`build_quiz.py --dir ..\题目\大数据分析 --static` 重新生成真实 `config.js`，并在本地预览运行中时触发「重建前端并重载」（`http://127.0.0.1:8765/__local` 或终端按 `[B]`）。

### SSH 与发布访问（只记地址与密钥路径，不记明文凭据）

- **线上站点**：`https://quiz.774822.xyz/`（统一刷题页入口 `https://quiz.774822.xyz/quiz/`）。
- **API**：`https://api.774822.xyz/api/cloud`。
- **GitHub 推送**：部署仓库远端 `git@github.com:wunamor/quiz-practice.git`。
  `~/.ssh/config` 已配置 `github.com`（`~/.ssh/git_ssh_id_ed25519`，账号 `wunamor`）与
  `github-wunameor`（`ssh.github.com:443`，`~/.ssh/github_wunameor_ed25519`，账号 `wunameor`），均已认证可用。
- **推送命令约定（减少授权弹窗）**：经用户明确确认推送后，优先拆分「本地同步/提交」与「远端推送」两步——先跑 `发布.ps1 -NoPush`（不带变化的 `-Message` 时更好匹配，或单独 `git commit`），再单独执行固定前缀的 `git -C "D:\learn\school\school-zjpc\2026-第一学期-主线课程\期末考试\_部署仓库" push origin main`，方便用户对 `git push` 固定前缀一次放行。
- **VPS**：`121.41.31.91`（`api.774822.xyz` 解析地址），SSH 密钥为 `~/.ssh/id_ed25519_ssh`；
  该 VPS 仅负责 OpenResty 转发 `/api/cloud/` → `127.0.0.1:18787`。
- **数据库**：真实数据库连接配置只放在 VPS 内部的 `/opt/quiz-cloud/.env`；
  密码、token、连接串等明文不写入仓库或任何文档。
- **MySQL 管理配置目录**：`D:\ProgramData\ssh\tianting\MySQL`（仅记录路径；管理员连接信息与部署凭据仅存目录内文件，不复制内容到仓库或文档）。

---

## 三、数据流（改任何一环，先看清上下游）

```
浏览器 Console（登录态，Cookie 不出浏览器）
  提取学习通作业.js  → __XXT.auto({deep:true})  → 下载 xxt-大数据分析-<时间戳>.json
  _inject_cards.js   → 自动遍历 knowledge/cards → 复制变量 __CARDSJSON 到剪贴板
                                   ↓ 放进 题目\大数据分析\数据\
  build_quiz.py   : 数据\*.json → 原始 HTML 结构化解析（可见文本兜底） → 人工规则/去重合并 → 01~/04~.md + 刷题.html + 数据\questions.json
  build_quiz.py   : 题目\_科目索引.json → 稳定 subjectKey → questions.json 的 uid = `<key>:<id>`，并生成统一 SPA 部署页
  build_videos.py : 大数据分析-章节视频.json + _章节小节.json + _章节文本.txt → 05-视频清单.md
  云端导入脚本    : 题目\_科目索引.json + 各科 数据\questions.json → MySQL subjects/questions（并迁移旧中文科目学习记录）
  统一 SPA（/quiz/）: 浏览器按 ?subject=<key> 调 /api/cloud/subjects/:key/questions 分页刷题 / POST .../exam 组卷（可带 ratio）/ GET .../question-index 拉全量题号索引
```

**导出 JSON 的结构**（`build_quiz.py: load_pages()` 依赖它）：

```jsonc
{ "version":"v1.0.0", "collectedAt":"...", "origin":"https://mooc1.chaoxing.com",
  "course": {"title":"大数据分析工具基础"},
  "pages": { "<label>": { "url","label","title","kind","text","html","bytes","capturedAt" } } }
```

`pages` 是 **以 label 为键的对象**（不是数组）；正文在 `text`（可见文本，解析主战场）和 `html`。

---

## 四、`build_quiz.py` 的已知坑（都踩过，别再踩）

1. **`load_pages()` 会跳过**：非 dict、没有 `pages` 键的文件（所以它自己写出的 `questions.json` 不会被二次吃进去）、以及 `url` 含 `studentcourse` / label 以「章节」开头的**目录页**——章节目录页里全是 `1.1 任务1.…`，不跳会被当成题号。
2. **BOM**：PowerShell `Set-Content -Encoding UTF8` 写出的 JSON 带 BOM，Python 侧一律 `encoding='utf-8-sig'`。
3. **题号锚点**：`RE_QSTART` 同时吃 `1.` 和 `(1)` 两种形式；**填空题的空号答案行 `(1) c=dict(zip(a,b))` 长得和题号一样**，靠「同行或次行没有题型标记 + 行首是括号」来排除（见 `parse_text` 里 `if not has_type and ...` 那段）。
4. **选项竖排**：学习通有时把 `A` 和内容分成两行，`merge_vertical_options()` 负责拼回去。
5. **答案来源与优先级**：结构化解析区分 `正确答案`（原页教师答案）、`我的答案`（作业作答记录）、`人工校对`（`数据\_人工校对.json` 覆盖）、`原页无答案`，写进 `answerSource`；`人工校对 > 正确答案 > 我的答案 > 原页无答案` 用于同题合并。`答案解析` 单独抽到 **`explain`** 并标 `explainSource`（`原页解析`/`人工补充`/`AI整理`），**不能**当答案；`AI讲解` 等按钮文字视为无解析；原页无解析的客观题会补简洁说明。`我的答案` 才显示作业作答警告，来源在刷题页有提示。
6. **答案换行**：`正确答案：` 后面空、答案在下一行（填空题常见），靠 `blines[bi+1:bi+4]` 前瞻；遇到 `0分` / `（1）` / 噪声行就停。
7. **判断题一定有 A/B 选项**（65/65），所以键盘能直接判分；填空题没有选项，只能 `S` 显示答案后自评。
8. **改解析规则必须跑 `--dir 自测`**，样本锁的是去重后 11 题的期望结果（单选7/判断2/多选1/简答1）。
9. **注册表 `exam` 配比校验**：`题目\_科目索引.json` 每科可选 `exam:{single,multi,judge}`，`build_quiz.py: _validate_exam()` 校验——键只允许 `single/multi/judge`、值必须是 1–200 的整数；非法（非对象/未知键/越界值）打印 `⚠` 告警并**忽略整条 `exam`**（不阻断构建，前端回落默认 60/5/10）；合法则透传进 `@@SUBJECTS_JSON@@` 由 SPA `buildExamPayload()` 作为 `ratio` 提交给后端 `createExam()`。
10. **AI 整理解析质量门**：`build_quiz.py: validate_ai_explains()` 检查 `explainSource='AI整理'` 的题——解析不得为空、不得为题干子串、**不得含选项字母指代**（覆盖 `X项`、`选项X`、`选X`、`（X）`、`X、Y`、`X“…”`、`X说法/正误`）；单选须含错因/排除词并点名至少一个错误选项（多字选项看去标点正文，单字选项须带引号或“X项”）；判断错题（`answerLetters='B'`）须含错因词。命中时打印前 20 条并 `raise SystemExit(1)`，不写任何生成物。此外 `build_structured_question()` 支持 `_人工校对.json` 用 `options: {"D": "新文案"}` 局部改写依赖顺序/字母的选项文本，无需改动原始导出 JSON。

---

## 五、模板约定（单科 `quiz_template.html` → `刷题.html`；统一 `/quiz/` 用 `_工具\前端\` Vue 工程）

- 单科离线页仍由 `_工具\quiz_template.html` 生成，保留原有行为（双击本地 `file://` 可用）；统一单页应用 `/quiz/` 现由 `_工具\前端\`（Vue 3 + Vite）构建，两者共享 `_工具\前端\utils\storage\` 的存储模块与错题集/备份修复；旧单文件 SPA（`quiz_spa_template.html` + `_工具\前端\legacy\`）只保留给 `--static-legacy` 回滚。
- 模板单独放在 `_工具\quiz_template.html`；旧版内联模块源码在 `_工具\前端\legacy\`（`bank.js` / `storage-core.js` / `storage-local.js` / `storage-cloud.js` / `storage-hybrid.js` / `cloud-ui.js`），生成时按 `/*@@INCLUDE:xxx.js@@*/` 内联成单文件。占位符 `@@DATA@@` / `@@TITLE@@` / `@@KEY@@` 等用 `str.replace` 注入（**不能用 f-string/`%`**，CSS 里全是 `%`）。
- 题库以 `const BANK = [...]` 内嵌（模板里解构 `window.QuizBank`），字段固定为：
  `id,type,stem,options[{key,text}],answerLetters,answer,answerSource,count,sources,explain,explainSource`（见 `write_html`）。
- 进度全在 `localStorage['xxtquiz::' + 标题]`，结构：
  `{done:{id:1|0|'reveal'}, wrong:{id:{n,pick,at}}, right:{}, revealed:{}, tab, idx, picks, notes, exam, opts}`。
  `opts = {dropWrongOnCorrect, answerMode, shuffleOptions, requeueScope, requeueCollections, requeueBase, requeueMultiplier, requeueMaxRetries, optsAt}` 是刷题行为配置，由 `storage-core.js` 的 `normalizeOpts()` 规范化：`dropWrongOnCorrect` / `shuffleOptions` 只接受 boolean（默认均 `true`）、`answerMode` 只接受 `'strict'|'lenient'`（默认 `'lenient'`）；`requeueCollections` 是 `wrongRemain/remain/all/wrong/hot` 的子集（去重，默认 `['wrongRemain']`，空数组=关闭；兼容旧字段 `requeueScope`：`off`→`[]`、`all`→全选、其它→`['wrongRemain']`，同时派生 `requeueScope`）；`requeueBase` 1–50 默认 6、`requeueMultiplier` 1–5 默认 2（保留 1 位小数）、`requeueMaxRetries` 1–5 默认 2；`optsAt` 为非负数，用于 `mergeStates()` 按新者胜合并。脏数据/缺省回落默认，老存档无该字段自动补默认。
  **`notes` 是按题号保存的作答草稿**（`{id: '输入框文本'}`），由 `normalizeState()` 只保留非空字符串，`mergeStates()` 按题取并集且同题本机优先，`hasData()` 计入草稿，`resetProgress()`（温和/彻底）都会清空。
  **`st.wrong` 早期是数字**，`wnorm()` 兼容两种；新增字段记得在 `let st = JSON.parse(...)` 那行补默认值，否则老用户的存档会炸。
- 判题后的即时反馈挂在 `window.__v = {id, ok, picked, ans}`（**不持久化**）：`ok===false` 才显示红色横幅并停下，`ok===true` 650ms 后 `next()`。文本题（填空/简答）额外带 `text:true` 与 `mode`，反馈行显示「你填 / 正确」而不是「你选」。
- **填空题自动校验与作答草稿（2026-12-23，单科页与旧 SPA 同步实现；Vue `/quiz/` 后续增加已处理题回来清空）**：
  - **草稿不再被清空**：解答题/填空题的输入框内容按题号存进 `st.notes`（`data-note="<id>"`），`input` 事件里 `syncNoteInput()` → `saveNoteDraft()` 立即 `saveLocalOnly()` 落盘、600ms 防抖后再走完整 `save()`（快照 + 云脏标记）；`render()` 用 `st.notes[q.id]` 回填 textarea。单科页保持旧语义；Vue `/quiz/` 只保留“未处理草稿”（只输入/只半选但未判定且未显示答案），一旦题目已判定或已显示答案，再进入时会清空当前轮输入/选择/答案展示。
  - **自动判题只针对 `type === 'blank'`**：`judgeBlank(q, text)` 按当前模式比对参考答案；答对记入已掌握并 650ms 后下一题，答错计入错题集并停在当前题展示「你填 / 正确」对比。简答题（`short`）只在答案可见且有草稿时给一条 `data-ui="matchHint"` 的**参考提示**（文案带「仅供参考，请自行判断」），不自动记分，仍由「✔ 我答对了 / ✘ 我答错了」自评。
  - **判定模式**在设置里（`#cfgAnswerMode` 下拉，按科目保存在 `st.opts.answerMode`，随 `optsAt` 合并、随备份恢复）：`宽松`（默认）忽略大小写、标点和空白，只比较剩余文字顺序；`严格`只合并连续空白并去首尾空白，其余必须完全一致。参考答案用 `/` 分隔多种可接受写法（如 `communication/communicative`），任一匹配即判对。
  - **交互入口**：填空题非空草稿按 Enter 或点「检查答案」（`data-a="check-blank"`，SPA 里按钮常驻、不必先有草稿）直接判定；空草稿按 Enter 等价于「显示答案」，走手动自评。Enter 判题要求目标是带 `data-note` 的 TEXTAREA，且不在 `mem`/`exam` 模式，忽略 `isComposing`、Shift+Enter 与 Ctrl/Meta/Alt 组合；简答题输入框的 Enter 完全不拦截（保留换行）。Vue `/quiz/` 的全局 `Space` 与 `Enter` 同口径：填空题有草稿时提交判定，无草稿时显示答案；已有判定结果时 `Space` / `Enter` 直接下一题。
  - 样式：`.hint.match-hint{display:block}` 覆盖移动端 `.hint{display:none}`，保证手机上也能看到匹配提示。
- **判题锁覆盖填空题 + 单科页补齐（2026-12-23）**：
  - **单科离线页也引入了 `judgedLock`**（此前只有统一 SPA 有）：`quiz_template.html` 新增 `judgeSig()/isJudgeLocked()/lockJudge()`，`chooseKey / judge / judgeBlank / markByKey` 全部早退，`render()` 检测签名变化自动解锁，`applyModeSwitch()` / `resetProgress()` 显式清锁。效果：`题目\<科目>\刷题.html` 里答完的题不能再重复点选项/自评刷次数，与线上 `/quiz/` 行为一致。SPA 侧把**科目 key 纳入签名**（`quiz:<subjectKey>:<idx>:<id>`），避免切科后同题号同下标继承上一科的锁。
  - **判定后填空输入框只读**：`card()` 在该题已判定时渲染 `<textarea readonly aria-readonly="true" placeholder="本题已判定，翻题后可重做">`，并配 `textarea[readonly]{cursor:default;...;border-style:dashed}` 样式；用 `readonly` 而非 `disabled`，草稿文字仍可选中复制。同时隐藏「检查答案」与「✔/✘ 自评」按钮（点了也不二次判定），`judgeBlank` 的**无参考答案**分支不加锁（还没真正作答，输入框保持可写）。
  - 锁定态按 Enter 直接 `next()` 翻到下一题（不再变成一个没反应的死键）；翻走再翻回来算新的一次访问，锁自动解除。
  - **Vue `/quiz/` 重做清理（2026-12-23）**：刷题模式下，只要某题当前轮已有 `done` 或 `revealed`（判定、自评、显示答案、空格揭示都算“已处理”），再次进入该题时只清该题的 `picks / done / revealed / notes`，保留 `attempts / right / wrong`；未提交草稿与多选半截选择仍保留。清空前会把当前输入/选择兜底写入 `attempts.lastPick`（已有正式 lastPick 时不覆盖），避免解答题正文被清空后无处追溯。
- **换题自动聚焦草稿框（2026-12-23，两模板同语义）**：`render()` 复用「换题」判定（`st.lastId !== cur.id`，与写 `lastId` 同一次判定），在 `#box.innerHTML` 写完后调用 `focusNoteInput(cur)`。条件：题目是 `blank`、模式不是 `mem`/`exam`、`matchMedia('(hover: hover) and (pointer: fine)')` 为真（**触屏/窄屏不抢焦点**，避免软键盘弹起遮住题干）、该题未被判题锁锁住、`document.activeElement` 不是别的 `INPUT`（正在搜索框打字时不抢）。`noteInputFor(q)` 用 `#box` 里的 `textarea[data-note]` 并校验 `dataset.note` 等于当前题号。同一题重复重绘（显示答案、改筛选没换题、草稿防抖保存）一律不聚焦，不打断正在输入的内容与光标。
- **草稿框内 Esc 退出聚焦**：`keydown` 在弹窗 Esc 处理之后、`INPUT/TEXTAREA/SELECT` 早退之前拦截——目标为带 `data-note` 的 TEXTAREA 且 `e.key === 'Escape'` → `preventDefault()` + `blur()`。因为自动聚焦后焦点在输入框里，通用快捷键会被早退挡住，Esc 是把 `→ ← / j k / s c x / Ctrl+Enter` 交还给页面的出口。

- 快捷键表在 `KEYMAP`（`a`~`f` / `1`~`6` → 选项下标），`keydown` 里先判断 `e.target.tagName` 是 INPUT/TEXTAREA/SELECT 就返回，保证写字的时候不误触。
- 模式：`mem 背题 / quiz 刷题 / exam 全真模考 / book 错题集 / wrong 只刷错题 / hot 只刷高频 / search 搜索`。
- **改完模板一定要跑 `node 自测\_ui_test.js` 和 `node 自测\_cloud_test.js`**：前者在假 DOM 里 eval 内嵌脚本，验证判分 / 自动跳题 / 错题集 / 快捷键 / 模考等交互；后者用 vm 沙箱测存储与合并规则。假 DOM 的 `innerHTML` 用 setter 强制 `String(v)`（真实 DOM 会隐式转字符串，模板里 `$('#box').innerHTML=[card(...)]` 传的是数组）。两个测试的假 DOM 都给元素补了 `querySelector('textarea[data-note]')` 桩（从已渲染的 HTML 里解析 `data-note` / `readonly` / `placeholder`，并统计 `focus()` / `blur()`），用于断言「换到填空题自动聚焦」「判定后输入框只读」；`_ui_test.js` 的失败行带 `FAIL` 字样（中文 ✔/✘ 在管道里会乱码，不便定位）。
- **云同步**：本地存储始终写 `localStorage`（`<LS>::cloud` 单独存同步元数据）；页面会探测 `https://api.774822.xyz/api/cloud/health`，成功才启用「备份与同步」弹窗里的云同步区（`CloudPanel` 以 `embedded` 模式内嵌在 `RecordDialog`；桌面齿轮菜单为「刷题设置 / 界面显示 / 备份与同步」三项；顶栏 `#syncBtn` 是手动同步图标），未登录/探测失败静默保持纯本地。登录支持用户名密码 + 邀请码注册；同步用顶栏图标/「同步」按钮，冲突三选一（云端覆盖本地 / 本地覆盖云端 / 按题合并）。管理员面板支持按用户名搜索用户（`GET /api/cloud/admin/users?kw=&limit=` 返回 `{users,total,hasMore}`，`limit=0` 仅计数；前端 250ms 防抖、上限 10 条、旧后端无 `total` 时兜底本地筛选）。后端在 `云端存储\`（VPS 上 systemd 运行单个 Node 进程，OpenResty 只反代 `/api/cloud/`，跨源 CORS 白名单放行 `https://quiz.774822.xyz`），数据库凭据与 `SETUP_TOKEN` 只放 VPS `/opt/quiz-cloud/.env`，不写进前端、不提交 `.env`。后端改了跑 `cd ..\云端存储; node 自测\api_test.js`（288 checks）。
- **本地预发布预览（2026-12-22，2026-12-23 适配 Vue 产物，2026-12-30 云代理与控制页）**：`启动刷题.cmd` 双击 → 无参数运行 `node _工具\local_preview_server.mjs --open`（有参数则原样透传，便于 `--port 0` 自测；服务退出码 42 时批处理会自动重启服务），控制台显示实际地址并自动开浏览器；找 Node 失败或服务退出非 0 时报错并 `pause`。服务复用 `云端存储\lib` 的 `createApp`/`createService` + `自测\memory-repository.js`，启动时用 `importBanks` 从本地 `题目\_科目索引.json`、各科 `questions.json`、`_考纲标签.json` 装载内存题库，不读 `.env`、不连 MySQL；`/quiz/` 多文件托管 `_部署\quiz\`（`index.html` + `assets\*` + `config.js`，带 MIME 表与路径穿越防护），只把 `config.js` 的 `apiBase` 改写成同源 `/api/cloud`，预览的是**当前工作区未发布版本**。**云路由默认透明代理线上**：非 `/subjects`（题库/标签/索引/模考始终走本地内存）的 `/api/cloud/*` 请求转发到 `https://api.774822.xyz/api/cloud`，转发 Cookie 与请求体、以线上 Origin 作为 `Origin`，并把响应 `Set-Cookie` 去掉 `Domain/Secure`、把 `SameSite=None` 改为 `Lax`，使 `http://127.0.0.1` 能保存线上会话并同步学习记录（`LOCAL_CLOUD_API`/`LOCAL_CLOUD_ORIGIN` 可覆盖）；加 `--local-cloud` 切回**纯内存云账号**（预置管理员 `test/test1234`，`/api/cloud/health` 返回本地关闭状态隐藏云入口，供 `_local_preview_test.js` 自测）。控制页 `http://127.0.0.1:8765/__local` 提供 `/__local/reload`（重载本地题库，保留内存仓库）、`/__local/rebuild`（隐藏跑 `build_quiz.py --static` 后重载）、`/__local/restart`（进程以 42 退出交给批处理重启）；TTY 快捷键 `[R]`/`[B]`/`[S]`/`[O]`/`[Q]`/`Enter`。`/` 与 `/quiz` 302 到 `/quiz/`（保留查询串），默认 8765 被占用最多顺延 20 个端口，`--port 0` 取随机端口且不自动开浏览器。`quiz_server.py` 仅保留为旧单科离线页入口。
- **统一 `/quiz/` 前端工程（2026-12-23 重构）**：现行实现是 `_工具\前端\` 的 Vue 3 + Vite + Vue Router + Pinia（Element Plus 按需引入，仅用于通用交互组件）；目录分层 `layouts/views/components/composables/stores/utils/apis/routers/styles/tests`，细节与约束见 `_工具\前端\README.md`。要点：
  - `build_quiz.py --static` 先隐藏执行 `npm run build`（Vite `base:'/quiz/'`，产物直接写 `_部署\quiz\`），再写 `_部署\quiz\config.js`（`window.__QUIZ_CONFIG__ = {subjects, apiBase, uiConfig}`，取自 `题目\_科目索引.json` + `_工具\ui_config.json`）；构建失败即报错退出，不产出半成品页面。`--static-legacy` 保留旧的单文件内联路径。**注意 `npm run build` 本身不写 `config.js`（那是 `public\config.js` 空科目占位），所以本地回归与发布都必须走 `build_quiz.py --static`（或内部调用它的 `发布.ps1`），否则 `_local_preview_test.js` 的 config.js 检查会误报。**
  - **`stores\quiz.js` 渐进式拆分**：2026-12-24 起分阶段把自动云同步下沉 `cloud.js`，备份/快照 → `backup.js`，模考 → `exam.js`，题号跳转 → `jump.js`，标签/统计 → `tags.js`，题库窗口/分页/锚定 → `bank.js`，视图渲染/填空聚焦 → `view.js`，并新增宿主桥 `quizHost.js`；`quiz.js` 保留同名转发 getter/action 门面（约 1,103 行），判题锁、导航、模式/重置编排与跨 store 渲染编排仍在核心，组件与 `window.__api` 调用面零改动。依赖单向无静态环：`quiz → {bank, tags, view, cloud, backup, exam, jump}`，子 store 之间只允许单向依赖（如 `view → {bank, tags, exam}`、`jump → {exam, cloud, ui}`、`backup → cloud`），需要核心状态机/保存/重绘时一律经 `quizHost.js` 运行时注入闭包，子 store 绝不 import `quiz.js`；核心能力经 `ensureQuizHost()`（幂等、`bootstrap/switchSubject` 与每个转调门面都会调）注入，沿用既有 `setCloudHooks` 约定。模块级 `AbortController`/在途 Promise/定时器/`salt` 配 `resetBankForTest()/resetTagsForTest()/resetExamForTest()/resetJumpForTest()` 与 `resetCloudForTest()` 清理，`resetQuizModuleForTest()` 统一调用并清空 `filters` 会话保留集；`pendingPromises()/whenIdle()` 聚合各子 store 的 `pendingList()`。阶段 1–4 的 `stores\` 备份在 `_备份\refactor-phase{1,2,3,4}-stores\`（`_备份` 不发布）。详见 `_工具\前端\README.md` 三/四节。
  - **三项体验优化（2026-12-25）**：① 上次答题科目 `xxtquiz::last-subject` 仅存本机（不进入 `st` / 备份 / 云同步），`switchSubject()` 成功走同科分支或完成切换时写入；根 `_部署\index.html` 有 `location.search || location.hash` 时原样转发，否则按该键跳 `/quiz/?subject=<encodeURIComponent(key)>`，无记录/异常回退 `/quiz/`，保留 `meta refresh`。②「剩余题」手动加入错题集（`markStar` / `toggleWrongSet` / `S` / 星标）写 `filters.sessionKeptAdd`，当前会话翻页返回仍可见，刷新后按错题规则移出。③ 设置区 `#cfgAnswerMode` / `#cfgSyncEvery` 外层标签改 `label.filter-select`（无边框/无背景，单层边框），复选框仍用 `.chk`；桌面设置面板与移动端抽屉共用。回归：`npm test` 137/137、`_local_preview_test.js` 33/33、`build_quiz.py --static` 全绿。
  - 科目仍走 `?subject=<key>`；hash 路由 `/#/practice|memory|exam|wrong|wrong-book|hot|search` 只映射模式预设，旧链接照用。
  - **随机顺序题号口径（2026-12-24）**：随机顺序（仅 `all/remain/hot` 的 `order=rand`；`wrong/wrongRemain` 固定 `order=ids` 不受影响）下，当前随机结果列表 `retRanList` 就是题序——卡片头题号 `posNum`、题号弹窗网格、`jumpGotoNumber`、点击跳转统一取当前 `retRanList` 的下标（展示从 1 开始），进度条与 `showEndHint` 节流用出场位置 `orderPos`；刷新/重新进入时随机模式忽略 `lastId` 断点恢复（`startBankReload` 消费 `restoreLastIdPending` 时 `st.idx` 置 0），直接显示新 `retRanList` 第一题，顺序模式仍保留 `lastId` 恢复。`jump.items` 保留当前出场顺序索引（随机时与 `/questions` 同 seed），网格点击走 `data-jump-idx` → `jumpTo(idx)` 按出场下标 `ensureWindowAt` 锚定；不再额外请求 `order=seq` 的 `/question-index`（无 `seqItems/seqTotal/seqKey/seqError/seqLoading`、`ensureSeqIndex`、`jumpToId`）。详见 `_工具\前端\README.md` 三节。
  - 题卡 / 模考卡 / 上下文栏 / 弹窗已全部模板化（无 `v-html`、无 HTML 字符串拼接）：`utils\rich.js` 返回结构化 AST 交由 `components\RichText.vue` 渲染并自动转义，`utils\render.js` 输出结构化视图模型，`ContextBar.vue` / `QuestionPanel.vue` / `ExamPanel.vue` 模板直绑事件（已移除 `boxClick / boxInput / examClick`）；草稿 `<textarea>` 绑定 `:value` 快照、`@input` 只写 `st.notes` 保持输入不重绘，**逐字保留 `styles\legacy.css` 的 DOM 契约**；`syncView()` 等价旧 `render()`，刷新 `boxView / statText / context / progWidth`。
  - 存储口径与旧版完全兼容（同 `localStorage` 键、同 `st` 结构、同快照/备份格式），后端与 MySQL 未改。
  - **设置拆分 / 错题间隔重练 / 云面板内嵌（2026-12-30）**：新增 `components\PracticeSettingsDialog.vue`（刷题偏好：选项乱序 `#cfgShuffleOptions`、答对移出错题集 `#cfgDropWrong`、填空判定 `#cfgAnswerMode`；错题间隔重练 `#requeueScopeChecks` 多选集合 + `#cfgRequeueBase`/`#cfgRequeueMultiplier`/`#cfgRequeueMaxRetries` + `#requeueRuleHint`；底部「重新刷题…」）；`RecordDialog.vue` 改名「备份与同步」并整合自动备份（`#cfgAutoSync`/`#cfgSyncEvery`/`#syncNowBtn`）、内嵌 `CloudPanel`（`embedded` prop，点击 `#recordCloudEntry` 展开）、本地导出/导入/快照与错题集导出/清空；`FilterPanel.vue` 只保留筛选；`SettingsPanel.vue` 桌面菜单拆为 `#pcPracticeEntry` / `#pcUiEntry` / `#pcRecordEntry`，移动抽屉对应「刷题设置」「备份与同步」入口，顶栏新增 `#syncBtn` 手动同步图标。`stores\quiz.js` 维持内存态重练队列（`requeueQueue`/`requeueStats`/`requeueStep`）：常规题答错入队 level 0 间隔 B，答对 level+1 达标 M 毕业（`deferMaster=true` 延迟写 right/清 wrong），否则按 `B × n^level`（上限 200）重排；答错退回 1 阶且间隔 ÷n，单题单会话累计答错 M+3 次止损；重练/巩固切到当前题时重新打乱选项，`QuestionPanel.vue` 显示 `data-ui="requeueBadge"`「↺ 重练/巩固 级别/目标」；刷新/切科/切集合/改筛选/重置清空队列。`stores\cloud.js` 管理员用户搜索：`ADMIN_USER_SEARCH_LIMIT = 10`、`searchAdminUsers(kw)`（序列号防并发陈旧响应）、`clearAdminUserSearch()`、`usersTotal/usersTotalAll/usersHasMore/usersLoading/userSearchKw`；`CloudPanel.vue` 搜索框 `#caUserSearch`（250ms 防抖、Enter 立即搜、清空按钮 `#caUserSearchClear`），旧后端未返回 `total` 时本地过滤兜底。
  - 回归改用 Vitest：`cd _工具\前端; npm test`（10 个 spec 文件 / 241 个用例：`tests\storage/render/quiz/flows/cloud/view/redo/requeue/diff/speech`.spec.js，假 `/api/cloud` 后端 + jsdom 挂载 QuizView）。
  - 阿里云 ESA Pages 使用部署仓库根目录的 `package.json` / `esa.jsonc` / `_工具\esa_build.mjs`：安装命令 `npm ci --prefix _工具/前端`，构建命令 `npm run build`，静态资源目录 `./`，Node 主版本 `26`。构建脚本先输出到 `_esa-build/quiz`，再只替换 `quiz/index.html` 与 `quiz/assets/`，保留 `quiz/config.js`，避免 Vite 的 `emptyOutDir` 清掉运行时配置。
- **统一 SPA 模板（旧版，仅 `--static-legacy`）**：`_工具\quiz_spa_template.html` 由 `build_quiz.py --static-legacy` 注入 `@@SUBJECTS_JSON@@`（active 且有题库的科目）、`@@API_BASE_JSON@@`、`@@UI_CONFIG_JSON@@`，单文件生成 `_部署\quiz\index.html`；模块源码在 `_工具\前端\legacy\`。根 `_部署\index.html` 只保留 `?subject=` / hash 跳转到 `/quiz/`。SPA 不内嵌 `window.QuizBank`，题目全部走 `QuizCloud` 适配器分页获取（`PAGE_SIZE=30`，进度 ≥65% 或剩余 ≤8 题时预取下一页）；搜索 / 题型 / 剩余 / 错题 / 高频 / 随机顺序 / 模考都以参数交给后端，模考用 `POST /subjects/:key/exam`（支持 body `ratio` 按科目配比组卷），刷新按存档 UID 用 `order=ids` 补拉恢复；另有 `GET /subjects/:key/question-index` 全量题号索引（只返回 `{id,type,chapter,points,count}`，`limit` 1–1000，仅此端点放宽，筛选/排序/`tagScope` 与 `/questions` 同口径）。接口细节以 `云端存储\说明.md` 为准，本文件不重复整张表。
- **考纲标签（章节 / 知识点）**：SPA 按科目请求 `GET /subjects/:key/tags`，用 `effectiveTagCatalog()` 派生有效目录（章节与知识点均在目录内、`points` 非空且属于主章节的有效题），隐藏 0 题章节/知识点（如 p7、p12 与空知识点）；筛选时 `chapter` 单值精确匹配、`points` 多选 OR，与题型/关键词/错题/剩余等条件 AND 组合，模考 payload 同步携带 `chapter`/`points`。知识点用胶囊多选（`#pointPills`，点击切换选中并同步 `aria-pressed`）；**同名知识点合并为一个胶囊**（`groupTagPoints(points)` 按知识点名分组，保持首次出现顺序）——例如英语三个单元都叫「完形填空」「翻译」时只显示 2 个胶囊，`data-point-key` 带整组 key（逗号连接）+ `data-point-count`，点一次整组一起选中/取消，`st.points` 仍保存原始 key，后端 `points` 的 OR 语义、存档与备份都不变；组内部分选中时胶囊为 `part` 半选态（`aria-pressed="false"` + `data-partial="true"`，`title` 写「已选 1/2，点击补齐」），再点补齐整组；选定具体章节后每组只剩一个成员，回到单 key 胶囊原样。合并时计数文案为 `共 N 类知识点（M 个）` / `已选 X 类 / Y 个`（无合并时仍是 `共 N 个知识点` / `已选 N 个`）；`#pointSearch` 实时过滤胶囊（合并后按**组名或组内任一章节名**命中整组，不改已选状态，清空恢复），切章清空搜索词与跨章已选。题卡展示题型徽章、章节与知识点名称。后端在科目有章节目录时按同一口径保护列表/模考/`tags.questions`（`buildTagScope` / `questionMatchesTagScope` / `buildQuestionFilter` 的 `tagScope`），无标签科目不受影响。按章正确率从 `<main>` 移到「统计」弹窗 `#statsModal`：入口 `#statsBtn[data-st=open]` 放在 `.save-wrap`（桌面顶栏与移动端设置抽屉共用），按本地 `attempts[id].total > 0` 计算已练题数、正确数取 `right` 标记，无练习显示 `—`；章节卡片两行（`.cs-top` 标题独占第一行，`.cs-bottom` 题量/正确率在第二行）。无标签科目自动隐藏筛选与统计；标签请求失败静默降级，不阻塞题库。
- **桌面端设置浮层**：`.save-wrap{position:relative}` 作为设置菜单锚点；`#cloudFold.pc-open` 为 `position:fixed`，由 `positionPcCloud()` 按 `#pcSettingsBtn.getBoundingClientRect()` 设置 `top/right`，窗口 resize/scroll 时重算，始终紧贴齿轮按钮正下方。
- **SPA 本地与云状态**：本机进度存 `xxtquiz::<key>`（如 `bigdata`），旧标题键 `xxtquiz::大数据分析 · 期末刷题` / `xxtquiz::期末考试 · 期末刷题` 及对应 `::cloud` 只复制迁移不删除；每个科目独立 runtime 与 sync manager，异步云操作只回写原科目，切科后不重绘当前页。冲突处理保存发起时的 manager。
- **集合口径与刷题设置（2026-12-21）**：剩余题（`remain`）= **没答对过、且不在错题集**的题；前端 `remainExcludeIds()` 把 已掌握 ∪ 错题 作为 `/questions` / `/exam` 的 `exclude`，`inCollection('remain')` 与之同口径。「剩余错题」（`wrongRemain`）不变：错题且未答对过。答完当次仍可回看：模块级 `sessionKept`（**不持久化**）让本次会话判定过的剩余题留在列表里（`exclude` 会减去这些 id），**刷新后**才从剩余题消失。答对是否移出错题集由 `st.opts.dropWrongOnCorrect` 决定（默认 `true`=旧行为）；`mergeStates()` 里 opts 按 `optsAt` 新者胜（相同留本机），仅当 `true` 时 `right` 才清掉 `wrong` 条目，`false` 时保留较新的 `wrong`。设置面板的 `#cfgDropWrong` 复选框（单科 `刷题.html` 位于筛选区折叠面板 `#filterFold` 底部的 `.filter-practice`；Vue `/quiz/` 已迁入 `PracticeSettingsDialog.vue`「刷题设置」弹窗）；记录备份的 `known` 字段列表已含 `opts` 与 `notes`。
- **统一 SPA 界面交互**：筛选区收进可折叠面板 `#filterFold`（默认折叠，按科目记忆 `xxtquiz::filter-open::<key>`，不写入 `st`）；桌面端顶部显示摘要栏 `#filterBar` + `#filterToggle`，手机端（≤760px）隐藏摘要栏并把 `#panelFilterToggle` 放进设置抽屉。答题卡加宽并支持 Python 代码块高亮，主按钮为「显示答案 / 下一题」，「加入错题集」为次级按钮；题号按钮打开 `#jumpModal` **全量题号跳转**：拉 `GET /subjects/:key/question-index` 全量索引（只含 `{id,type,chapter,points,count}`，`limit` 1–1000 默认 1000，`total>1000` 由前端分批拼接；缓存键 `subjectKey|bankVersion|desc.sig`），弹窗带题型胶囊（`#jumpTypes`，只列实际存在的题型，多选 OR 过滤）、**每屏 100 号分页**（`JUMP_PAGE_SIZE`）与「跳转到题号」定位；点击未载入的题号走 `ensureWindowAt()` 锚定加载（`bank` 新增 `baseOffset`=窗口起点全局下标，锚定 offset=目标−`ANCHOR_LEAD`(15)），题号统一由 `currentPosNum()` 计算。刷题模式题号按「正确 / 错误 / 未做」着色，全真模考只按「已做 / 未做」着色（模考操作栏也有「题号」按钮）；同一题同一时间只能判定一次（`judgedLock` 判题锁，重复点击/键盘不再累计作答次数，翻题后解锁；签名 `quiz:<subjectKey>:<idx>:<id>` / `exam:<subjectKey>:<no>:<id>`，科目必须进签名，否则切科后同题号同下标会继承上一科的锁），判题锁样式 `.opt.locked` **不再整体降透明度**，仅保留 `cursor:default`，未判定未选中的选项只轻微降饱和。**全页只有一处进度显示**：卡片头 `.qpos-btn`；`#stat` 与 `#context` 都不再显示「第 N / M 题」。列表刷完时 `roundFinished()` / `endReached()` 出 `doneCardHtml()` 完成卡（标题「🎉 本轮已刷完」+ 已做/正确/错题统计 + 去错题集 / 切到全部题目 / 再刷一轮）；到底后继续点「下一题」或按 `→` 触发 `showEndHint()` 轻提示（复用 `#cloudToast`，4 秒节流）。刷新恢复存档题号时 >30 的号不再被夹到第 30 题（`restoreStoredIdx()`；`render()` 不再无条件夹取）。快捷键：`←/→` 翻题、`Space` 与 `Enter` 完全等价（有选择就判定；Vue `/quiz/` 里填空题有草稿也会直接判定；已判定就下一题；未选答案显示答案，模考交卷）、`Ctrl+Enter` 显隐答案、`S` 加入/移出错题集，保留 `A~F/1~6`、`C/X`、`?`、`Esc`。全局深色滚动条。管理员新建用户/邀请码表单使用常驻 `label.cloud-field` 标签，输入框 `flex:0 0 auto` 保持原高度。
- **移动端（≤760px）与交卷确认**：题头并入卡片一行（左「题型 · 分值」徽章，右「N / M」+ 星标），孤立 `#context` 卡与 `#appTitle` 在移动端隐藏，科目下拉成为移动端主标题；`.tag.chapter/.tag.point` 字号 10px、配色更淡，知识点名被章节名包含时去重（`questionTagHtml()`）。新增吸底操作栏 `.q-dock`（`position:fixed` + `env(safe-area-inset-bottom)`，`main` 底部留白 96px）：只含 上一题 / 题号 / 下一题，下一题为 Primary 加宽。交卷入口：模考时顶栏出现 `#examSubmitTop`，卡片内交卷按钮为琥珀色系；所有交卷路径（按钮、顶栏、`Enter`）统一走 `requestExamSubmit()` 二次确认——有未做时文案「还有 N 题未做，确认交卷？」，全做完时「全部题目已作答，确认交卷？」。
- **科目模考配比（R9）**：`题目\_科目索引.json` 每科可选 `exam:{single,multi,judge}`（`bigdata` 60/5/10、`xi-econ` 40/15/15，即思政模考 70 题、满分 85：单选1/多选2/判断1）；SPA `buildExamPayload()` 携带 `ratio`（缺失/非法逐键回落默认 60/5/10，`examRatioOf()`/`DEFAULT_EXAM_RATIO`），后端 `createExam()` 支持 `ratio`（非法 400 `invalid_ratio`，总和 >200 400，池内不足按实际）。
- **R10：题量计数 / 重新刷题 / 跳题 / 断点恢复 / 定时云同步（2026-12-22）**：
  - **#1 题型计数联动**：后端 `listQuestions` 返回 `typeCounts:{single,multi,judge,short}`（按 `type_group` 统计当前筛选池，不受 `types` 参数影响）；SPA `currentTypeCounts()` 优先用 `bank.typeCounts`，缺失回落 `active.subject.counts`，空集合清零；单科页按本地集合与关键词统计。
  - **#2 重新刷题**：`resetProgress(hard)` 默认温和模式，只清 `done/revealed/picks/idx/lastId/exam/held/sessionKept`，保留 `attempts/right/wrong` 统计与错题本；彻底模式（二级选项 + `confirm` 确认）还清空统计/已掌握/错题本。弹窗默认勾选「先下载备份 JSON」，勾选时先导出再重置；单科页与 SPA 同语义。
  - **#3 held 错题跳题**：`next()` 的 `held` 分支先清 `heldId` 再重算池——题目仍在池中则前进一题（页尾 `hasMore` 先 `loadMore` 再 `advanceAfterMore`）；已离开集合则取 `min(oldIdx, len-1)`；池空归 0 并 `showEndHint()`。单科页无分页，同语义无 `showEndHint`。
  - **#4a `lastId` 刷新恢复**：`st.lastId` 持久化，`render()` 当前题变化时写 `st.lastId` 并只 `saveLocalOnly()`；SPA 用 `question-index` 分批定位，剩余题查不到时查全量索引定位到其后一题并 toast「上次题目已离开「剩余题」，已定位到其后一题」，否则回落 `restoreLegacyIdx`；仅在刷新/切科/导入/云端覆盖后的首次加载消费 `restoreLastIdPending`，首屏失败保留标记；`resetView()`/`applyModeSwitch()` 清标记。单科页 `restoreIdxByLastId()` 同语义。
  - **#4b 定时云同步与本地滚动快照**：`normalizeSync()` 生成 `st.sync={auto:true,everyMin:5,snaps:10,syncAt:0}`（`everyMin` 仅 1/5/15/30，`snaps` 1–10），纳入 `normalizeState`、`mergeStates`（`syncAt` 新者胜）和备份 `known`（`sync,lastId`）。`createSnapshotStore` 写 `lsKey+'::snap::<slot>'` 与 `lsKey+'::snapIndex'`（环形 10 份、内容相同去重、配额不足降级 3 份）。`storage-hybrid.js` 提供 `autoSyncTick()/scheduleAutoSync()/stopAutoSync()`：仅在 dirty 时同步，冲突自动 merge；SPA 登录后启动定时器，`visibilitychange→hidden` 补传；备份弹窗列出快照并支持恢复；不做 `beforeunload` 发请求，也不上传快照到云端（后者留 TODO）。
- **记录备份与错题集导出**：`buildRecordText/parseRecordText` 带 `subjectKey`，跨科备份拒绝导入，旧裸状态与数字错题记录先迁移；已登录云同步时顶层附带 `account:{username,role}`，不包含密码，导入时忽略该字段；错题集导出按错题顺序用 `order=ids` 拉题（每批最多 200）并修复了选项「← 正确 / ← 你选的」标注。改 SPA 模板或相关前端跑 `node _工具\自测\_spa_test.js`（630 项断言）、`node _工具\自测\_cloud_test.js`（146 项）、`node _工具\自测\_ui_test.js`（281 项）；后端改完跑 `cd ..\云端存储; node 自测\api_test.js`（288 checks）。

---

## 六、学习通侧的事实（要重新抓数据时用得上）

- 必须在 **`mooc1.chaoxing.com`** 域下执行脚本，跨域 fetch 会被 CORS 拦。
- 作业列表：`/mooc2/work/list?courseId=…`；每份作业的复习页里才有完整题干+答案。
- 章节目录页：`mooc2-ans.chaoxing.com/mooc2-ans/mycourse/studentcourse?courseId=261562118&…`，
  里面 `toOld('261562118','<chapterId>','154754753',0)` 是跳小节的函数，**chapterId 列表从这里正则提取**。
- 视频任务点不在目录页，在 **`/mooc-ans/knowledge/cards?clazzid=…&courseid=…&knowledgeid=<chapterId>&…`**，
  同源 `fetch` 即可；视频标记是 `iframe[module="insertvideo"]` 的 `data` 属性（`name`/`hsize`/`jobid`），
  时长在 `mArg` 里的 `"attDuration"`（秒）。
- `courseId=261562118`、`clazzid=154754753`、`cpi=571526413` 是本门课的固定参数（写死在 `build_videos.py: LINK`）。
- 链接里的 **`enc=` 是会话级校验串，会过期**，别把它当长期可用资源写进文档。
- 控制台里把数据取出来的可靠通道：`copy(x)` → PowerShell `Get-Clipboard -Raw`（能拿 150KB+，比读无障碍树靠谱，树里文本 ~160 字符就截断）。
- 频率限制：页面报 9010 / 无权限就等 5 分钟，别连点。

---

## 七、动手规则（本目录特有）

1. **只在相关科目目录里写文件**；跨科目或写到仓库根目录，先停下来问用户。
2. **◇ 生成物不要手改**：`01~/05~.md`、`04-主观题与其他.md`、`刷题.html`、`数据\questions.json` 都是脚本输出，
   要改内容就改 `build_quiz.py` / `build_videos.py` 再重跑，否则下次跑就没了。
3. **★ 手写文档**（`00-考试要求与复习指南.md`、`01-阅读程序题-模板与练法.md`、各科目 `00-复习计划.md`、`README.md`）
   做**局部修改**，不要整篇覆盖——里面有和用户逐字对齐过的考纲拆解。
4. **不要删 `数据\` 里的原始 JSON**（`大数据分析-作业.json` 4.5MB 是唯一原始来源），要清理只清 `_` 开头的中间件。
5. 文档一律 **UTF-8 + Markdown**，文件名中文，表格化、可扫读；引用同目录文件用相对路径 Markdown 链接。
6. 不把 `enc=` 链接、Cookie、token 写进任何提交。
7. 改完自查：`--dir 自测` 题数没变、`node 自测\_ui_test.js`「全部通过」、`node 自测\_spa_test.js`「ALL PASSED」（旧模板回滚路径）、`node 自测\_cloud_test.js`「ALL PASSED」、`node 自测\_local_preview_test.js`「ALL PASSED」；改统一 `/quiz/` 还要 `cd 前端; npm test` 全绿并用 `build_quiz.py --static` 重建；后端改完跑 `cd ..\云端存储; node 自测\api_test.js`；目标目录外没有新文件。

---

## 八、待办 / 已知缺口

- [ ] 其余 4 门 planned 课程（人工智能、数字化生产运作管理、数字营销、科研设计）：等《期末考试要求.docx》/题源放进各自目录，照 README 三步走（`build_quiz.py --dir ..\<科目>` 直接可用）。
- [x] **英语线上发布已完成**（2026-12-23）：`english` 的 39 题已 `import_questions.mjs` 导入 MySQL、`quiz-cloud` 已重启、`发布.ps1` 已推送（部署仓库 `461593b`）。
- [x] **统一 `/quiz/` 已重构为 Vue 工程**（2026-12-23，见 `_工具\前端\README.md`）：本地 `npm test`、`_local_preview_test.js`、`_spa_test.js`（旧路径）、`api_test.js` 全绿；重构前的单文件版本备份在 `_备份\vue重构前_2026-12-23\`。
- [x] **Vue 版 `/quiz/` 已推送线上**（2026-12-23）：部署仓库 `f886a7a` 已通过 `_工具\发布.ps1` 推送到 GitHub；阿里云 ESA Pages 读取部署仓库根目录 `esa.jsonc`，自动执行 `npm ci --prefix _工具/前端` 与 `npm run build`，并托管部署仓库根目录静态文件。
- [x] **`stores/quiz.js` 渐进式拆分完成**（2026-12-24）：自动云同步下沉 `cloud.js`、备份/快照 → `backup.js`、模考 → `exam.js`、题号跳转 → `jump.js`、新增宿主桥 `quizHost.js`；`quiz.js` 保留门面（约 2413→1886 行），依赖单向无静态环，调用面零改动。`npm test` 124/124、`_local_preview_test.js` 31/31、`build_quiz.py --static` 全绿。各阶段备份在 `_备份\refactor-phase{1,2,3,4}-stores\`（保留待线上稳跑两天后再清理）。
- [ ] **Vue 版仍需真机人工确认**：手机端 `.q-dock` 吸底与安全区、题头一行、交卷二次确认（iOS Safari / 微信内置浏览器）、填空题自动聚焦不弹软键盘——假 DOM 只断言了结构、类名与调用链。
- [x] 题库解析已覆盖 `刷题.html`（显示答案 / 错题集 / 导出 txt）、`数据\questions.json` 与 4 个题库 md；原第 195 题解析泄漏已由结构化 HTML 解析消除。
- [ ] 111 道 `我的答案`（78 道客观题、6 道填空、27 道简答）来自作业作答记录而非教师标准答案；刷题页已单独提示，若要更高把握可再抓「试卷/复习」页核对。
- [ ] 1 道简答（作业-09-57417734）原页无答案，已如实标 `原页无答案`，未编造答案。
- [ ] 多选题没有「漏选得一半分」的判法（期末规则未确认，现在按全对给分）。
- [ ] `fetch_xxt.py` 从没在真账号上跑通，属于备用方案，改动前问用户。
- [ ] 章节视频的 `enc` 过期后，`05-视频清单.md` 里的链接要重新生成（重跑 `_inject_cards.js` + `build_videos.py`）。
- [ ] **[TODO] 模考配比后台可配置**：现状是 `exam:{single,multi,judge}` 写在 `题目\_科目索引.json`，由 `build_quiz.py` 注入 `@@SUBJECTS_JSON@@`、前端 `buildExamPayload()` 携带、后端 `createExam()` 消费；改配比需要重新构建发布。后续应搬进 `subjects` 表（新增 `exam_config` JSON 列）+ 页面「管理员」面板按科目配置 + `PATCH /api/cloud/admin/subjects/:key/exam-config` 接口与对应 `api_test` 断言，改后 `version` 自增让前端自动重取。
- [ ] 「本轮已刷完」完成卡（`doneCardHtml()`）的已做/正确/错题统计口径是**科目级历史**（`attempts`/`right`/`wrong` 全量），非当前筛选子集——筛选后池内无法枚举子集统计，展示数字会大于子集实际。
- [ ] **[TODO] 管理员改题的分层编辑**：需要把「人工编辑层」与「生成层」分离，扩展 `_人工校对.json` 的 stem/options/answer 覆盖并加 `manuallyEdited` 标记，避免构建覆盖管理员编辑。
- [ ] **[TODO] 快照上云**：当前本地滚动快照只存浏览器 `localStorage`，未上传云端、也不跨设备同步，后续可评估接口与配额方案。
- [ ] **重洗 `xi-econ` 含选项字母的旧解析**：按第九节「严禁任何选项字母」口径重洗 [习近平经济思想概论/数据/_人工校对.json](题目/习近平经济思想概论/数据/_人工校对.json)（`[A-D]项` 72 条，含 `E项` 78 条，含裸字母指代约 94 条）并重跑 `build_quiz.py` 质量门。

---

## 九、AI 题目解析编写规范

> 适用于后续所有 AI 会话生成或重写题目解析（`explain`，尤其 `explainSource='AI整理'`）。与第四节第 10 条 `build_quiz.py: validate_ai_explains()` 自动质量门配合执行；只约束解析文案，不改动题库数据与业务代码。

### 1. 核心原则（反水话、禁选项字母、防幻觉）

- **禁止复述题干凑字数**：不得使用「本题考查了……」「由题干可知……」「因此选 X」「其余选项均不正确 / 与题意不符」等空洞套话。
- **严禁出现任何选项字母（含 `A项“…”`、裸字母 `选A`/`B错误`/`A、B` 等）**：前端默认开启选项乱序（`utils/quiz.js` 的 `optShuffleEnabled = true`），任何固定字母在乱序后都会错位误导；提及正确项或干扰项时，必须直接引用该选项的**连续原词/关键短语**（如 `「一锤一锤接着敲」` 或 `“一锤子就能钉好”`），**不要中间改写或跳字**（否则 `_explain_cites_option()` 去标点子串匹配会失败）；**单字选项须加引号**（如 `“一”` / `「一」`）。`xi-econ` 现有 72 条 `[A-D]项`（含 `E项` 78 条、含裸字母指代共约 94 条）均需按此规范重洗。
- **防幻觉硬禁令**：禁止编造年份、会议名称、文件全称、统计数字、原话出处；没有十足把握时只讲概念、逻辑与排除理由，宁可不写日期数字也不要瞎编。
- **篇幅与换行**：单题解析控制在 **60～180 字**、信息密度高；注意前端保留 `\n` 的是 `styles/question.css` 的 `.ans-explain { white-space: pre-wrap; }`（不是 `RichText.vue` 本身），且 `build_quiz.py` 的 `_append_md_explain()` 遇 `\n` 会把整段解析包进 ```` ```text ```` 代码块，**优先写成单段不换行**（若确需分点，需知悉 `.md` 会变成代码块）。

### 2. 分题型必填结构与质量门对齐

- **自动强校验（`build_quiz.py: validate_ai_explains()`，不通过直接中止构建）**：
  - `explain` 不得为空，去空白后不得为题干子串；
  - **单选题**：须含错因/排除词（`AI_EXPLAIN_CUE_RE`：`不是/并非/不包括/不属于/不能/错在/有误/错误/混淆/颠倒/片面/夸大/缩小/绝对/排除/无关/偷换/以偏概全/说反了/不对/不正确/不准确/不选/不属/误`），且引用至少 1 个错误选项正文（单字选项须加引号）；
  - **判断错题（`answerLetters == 'B'`）**：须含错因词（`AI_EXPLAIN_REASON_RE`：`错误/错/反了/有误/不正确/不对/不准确/片面/混淆/误/不是/并非/而非/而不是/不能/只有/颠倒/夸大/缩小/绝对/说成/并未/没有/尚未/不需要/不仅仅/旧表述/沿用的是/不存在/不属于/模糊/未/无需`）。
- **人工/提示词软规范（脚本暂未拦截，但 AI 必须遵守）**：
  - **单选题 / 多选题**：1 句话点明考点/依据 + 逐个点出主要干扰项错在哪里（偷换概念、范围扩大/缩小、因果倒置、时态/主体错误等）+ 可选 1 句速记点。
  - **判断题**：错题指出原句**错在哪几个字**并给出**修改后的正确表述**；对题补充成立前提、适用边界或易混反例，不得重复题干。
  - **填空题 / 简答题 / 计算题**：给出**得分关键词 / 核心逻辑链 / 关键计算步骤**（计算或代码题须写中间步骤），标注常见漏答点。
  - **字数、禁选项字母、反套话、防幻觉**均属软规范，需在生成时自检。

### 3. 正反例对照

反例（禁止）：

```text
本题选 B，因为发扬钉钉子精神就是要一锤一锤接着敲，A、C、D 说法均不正确。
```

正例（推荐，单段无换行、无选项字母）：

```text
考点是工作方法论中的久久为功与抓落实。正确表述「一锤一锤接着敲」强调持续发力、抓铁有痕的落实过程；干扰项「一锤子就能钉好」「快速完成」违背长期性，「数量越多越好」把重实效偷换成了堆数量。
```

> 引号兼容 `「…」` 与 `“…”`（`_explain_cites_option()` 均识别）；单字选项务必带引号。

### 4. 执行边界与旧解析重洗触发标准

- **写入位置与批次**：学习通题源写 `数据\_人工校对.json` 的 `overrides["<source>::<rawId>"]`（保留原有 `exclude` / `idAliases`）；手工题源写 `数据\_自编题.json`；**不改原始导出 JSON、不改 `answer`**，`explainSource` 统一写 `"AI整理"`；建议每批只处理 **10～15 题**；写完必须跑 `python _工具\build_quiz.py --dir ..\题目\<科目名>` 过质量门。
- **重洗触发标准**：抽查发现已有解析满足以下任一情况时，需按本规范重写：
  - 字数过短（如 `< 25` 字且非简单公式）；
  - 仅复述题干/答案；
  - **含任何选项字母指代**（含 `选A`、`B错误`、`A项“…”`、`E项“…”`、`A、B` 等）；
  - 包含「其余选项不正确」类套话。
