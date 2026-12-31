/**
 * 声明式集合策略注册表（Collection Policy Registry）
 *
 * 设计目的：
 * - 将原本散落在 `stores/quiz.js`、`stores/bank.js`、`stores/exam.js`、`utils/render.js`、
 *   `components/FilterPanel.vue`、`components/ResetDialog.vue` 中的集合判断分支，统一收口为单一事实来源。
 * - 所有策略对象均经 `Object.freeze` 冻结，运行时只读，禁止业务代码就地修改。
 * - 本模块为零依赖纯函数模块，可被任意 store / utils / components / tests 安全引用，不引入循环依赖。
 *
 * 策略字段说明（CollectionPolicy）：
 * @typedef {Object} CollectionPolicy
 * @property {string} key                    集合唯一键（与后端及 `st.collection` 一致）。
 * @property {string} label                  集合中文展示名（与 `COLL_NAME` 保持一致）。
 * @property {boolean} keepOnAction          做对/标星/标记掌握/自评后是否写入当前会话保留集 `sessionKept`（刷新/切集合/重置后才移出）；同时决定该集合是否为「动态集合」。
 * @property {boolean} endPageOnLastNext     刷题模式下到达最后一题后再执行 `next()` 是否显式进入「本轮已刷完」结束页。
 * @property {'all'|'wrong'} resetScope      「重新刷题」与完成卡「再刷一轮」打开弹窗时的默认重刷范围。
 * @property {'remain'|'wrongRemain'} redoTarget 「再刷一轮」确认后自动跳转并从第 1 题开始的目标集合。
 * @property {boolean} isWrongCollection     是否属于错题集合（决定错题工具栏显隐、错题重刷是否复位题号、后端查询是否按 `ids` 拉取）。
 * @property {boolean} useWrongSort          是否启用错题排序控件 `wrongSort`（随机顺序下仍隐藏）。
 * @property {boolean} excludeMastered       错题集合内是否排除已掌握题（`st.right[id]`）；仅 `wrongRemain` 为 `true`。
 * @property {'all'|'exclude'|'ids'|'hot'} queryMode 后端 `/questions` 与 `/exam` 的取题策略：
 *   - `'all'`：不追加集合筛选参数；
 *   - `'exclude'`：传 `exclude` 排除已掌握 ∪ 错题（扣除 `sessionKept`）；
 *   - `'ids'`：传本地 `wrongIdsFor(collection)` 列表；
 *   - `'hot'`：传 `hot=1` / `hot=true`。
 * @property {boolean} restoreRemainOnMissing 刷新按 `lastId` 恢复进度时，若目标题已离开本集合，是否回退定位到全量顺序中的后一题。
 *
 * 不变量约束：
 * 1. `isWrongCollection === true` 的集合，`queryMode` 必须为 `'ids'`，`resetScope` 为 `'wrong'`，`redoTarget` 为 `'wrongRemain'`。
 * 2. `endPageOnLastNext === true` 的集合，必须同时满足 `keepOnAction === true`（否则做完最后一题会直接空池而无法触发 `next()` 进入结束页契约）。
 * 3. `useWrongSort === true` 的集合必须是 `isWrongCollection === true`。
 * 4. 未知集合键通过 `getCollectionPolicy()` 查询时统一回退到 `COLLECTION_POLICIES.all`，避免调用方空指针。
 *
 * 未来新增集合时应该怎么接：
 * 1. 在下方 `COLLECTION_POLICIES` 新增一条冻结后的策略对象，补齐全部字段并遵守上述不变量；
 * 2. 在 `utils/constants.js` 的 `COLL_NAME` 同步补充展示文案（与 `policy.label` 一致）；
 * 3. 若该集合需要进入前端 UI 选择器，在 `FilterPanel.vue`（及按需 `PracticeSettingsDialog.vue`）加入选项；
 * 4. 若该集合有专属空池提示文案，在 `utils/render.js` 的 `emptyPoolLines()` 补充分支；
 * 5. 运行 `tests/contracts.spec.js`——契约矩阵基于 `COLLECTION_POLICIES` 自动展开，新集合会被自动验证。
 */

/**
 * 全部题目集合的声明式策略表（已冻结）。
 * @type {Readonly<Record<string, Readonly<CollectionPolicy>>>}
 */
export const COLLECTION_POLICIES = Object.freeze({
  all: Object.freeze({
    key: 'all',
    label: '全部题目',
    keepOnAction: false,
    endPageOnLastNext: false,
    resetScope: 'all',
    redoTarget: 'remain',
    isWrongCollection: false,
    useWrongSort: false,
    excludeMastered: false,
    queryMode: 'all',
    restoreRemainOnMissing: false,
  }),
  remain: Object.freeze({
    key: 'remain',
    label: '剩余题',
    keepOnAction: true,
    endPageOnLastNext: true,
    resetScope: 'all',
    redoTarget: 'remain',
    isWrongCollection: false,
    useWrongSort: false,
    excludeMastered: false,
    queryMode: 'exclude',
    restoreRemainOnMissing: true,
  }),
  wrong: Object.freeze({
    key: 'wrong',
    label: '错题',
    keepOnAction: true,
    endPageOnLastNext: false,
    resetScope: 'wrong',
    redoTarget: 'wrongRemain',
    isWrongCollection: true,
    useWrongSort: true,
    excludeMastered: false,
    queryMode: 'ids',
    restoreRemainOnMissing: false,
  }),
  wrongRemain: Object.freeze({
    key: 'wrongRemain',
    label: '剩余错题',
    keepOnAction: true,
    endPageOnLastNext: true,
    resetScope: 'wrong',
    redoTarget: 'wrongRemain',
    isWrongCollection: true,
    useWrongSort: true,
    excludeMastered: true,
    queryMode: 'ids',
    restoreRemainOnMissing: false,
  }),
  hot: Object.freeze({
    key: 'hot',
    label: '高频题',
    keepOnAction: false,
    endPageOnLastNext: false,
    resetScope: 'all',
    redoTarget: 'remain',
    isWrongCollection: false,
    useWrongSort: false,
    excludeMastered: false,
    queryMode: 'hot',
    restoreRemainOnMissing: false,
  }),
});

/**
 * 查询指定集合键的只读策略对象；未知/空键安全回退到 `all` 策略。
 * @param {string} collection 集合键名（如 `'all' | 'remain' | 'wrong' | 'wrongRemain' | 'hot'`）。
 * @returns {Readonly<CollectionPolicy>}
 */
export function getCollectionPolicy(collection) {
  if (typeof collection === 'string' && Object.prototype.hasOwnProperty.call(COLLECTION_POLICIES, collection)) {
    return COLLECTION_POLICIES[collection];
  }
  return COLLECTION_POLICIES.all;
}

/**
 * 按断言筛选集合策略列表，供契约测试矩阵与业务批量查询复用。
 * @param {(policy: Readonly<CollectionPolicy>) => boolean} predicate 筛选函数。
 * @returns {Array<Readonly<CollectionPolicy>>}
 */
export function listCollectionsBy(predicate) {
  const all = Object.values(COLLECTION_POLICIES);
  if (typeof predicate !== 'function') return all;
  return all.filter(predicate);
}

/**
 * 按策略在本地题库窗口内判定单道题是否属于当前集合（与后端查询口径严格对齐）。
 * @param {Readonly<CollectionPolicy>} policy 集合策略对象。
 * @param {{ id: number, count?: number }} q 题目对象。
 * @param {{ right?: Record<string, any>, wrong?: Record<string, any> }} st 学习状态。
 * @param {boolean} kept 是否命中当前会话保留集 `sessionKept`。
 * @returns {boolean}
 */
export function matchesCollectionQuestion(policy, q, st, kept) {
  if (!q) return false;
  if (!policy || policy.queryMode === 'all') return true;
  if (policy.queryMode === 'hot') return q.count > 1;
  if (kept) return true;
  const right = st && st.right ? !!st.right[q.id] : false;
  const wrong = st && st.wrong ? !!st.wrong[q.id] : false;
  if (policy.queryMode === 'exclude') return !right && !wrong;
  if (policy.queryMode === 'ids') return policy.excludeMastered ? (wrong && !right) : wrong;
  return true;
}
