// 存储核心模块：学习记录的结构规范化、按题合并算法与序列化大小计算。
// 不访问 localStorage / 网络，方便在 Node 里单独做单元测试。
(function (global) {
  'use strict';
  const TYPE_DEFS = [['single', '单选'], ['multi', '多选'], ['judge', '判断'], ['short', '简答/其他']];
  // 考纲标签 key 格式：与服务端/导入校验保持一致；只接受合法章节与知识点标识。
  const CHAPTER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
  const POINT_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
  // 桌面端可配置模块的稳定 ID；模板负责文案与 DOM 标记，这里负责存档校验与同步合并。
  const UI_MODULE_KEYS = [
    'search', 'saveState', 'record', 'cloud', 'progress',
    'types', 'collection', 'mode', 'order', 'sort', 'shuffle',
    'wrongTools', 'stat', 'shortcutHint',
    'contextBadges', 'contextFilter',
    'cardTags', 'verdict', 'explain', 'source', 'answerNote', 'actions',
  ];

  // 只保留需要的字段并做深拷贝，避免旧存档字段互相污染。
  function objCopy(v) {
    return (v && typeof v === 'object' && !Array.isArray(v)) ? JSON.parse(JSON.stringify(v)) : {};
  }

  // 桌面端界面配置：只保留已知模块的布尔值，丢弃未知键和脏数据；旧存档没有 ui 时返回 null。
  function normalizeUi(raw) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const srcModules = (raw.modules && typeof raw.modules === 'object' && !Array.isArray(raw.modules)) ? raw.modules : {};
    const modules = {};
    let hasModule = false;
    UI_MODULE_KEYS.forEach(key => {
      if (typeof srcModules[key] === 'boolean') { modules[key] = srcModules[key]; hasModule = true; }
    });
    const updatedAt = Number.isFinite(+raw.updatedAt) ? Math.max(0, +raw.updatedAt) : 0;
    if (!hasModule && typeof raw.compact !== 'boolean' && !updatedAt) return null;
    return {compact: !!raw.compact, modules, updatedAt};
  }

  // 刷题行为配置（目前只有「答对后自动移出错题集」开关）：默认开启，保持老版本行为；
  // 只接受 boolean 的 dropWrongOnCorrect，脏数据/缺省一律回落到默认值。
  function normalizeOpts(raw) {
    const src = (raw && typeof raw === 'object' && !Array.isArray(raw)) ? raw : {};
    return {
      dropWrongOnCorrect: typeof src.dropWrongOnCorrect === 'boolean' ? src.dropWrongOnCorrect : true,
      optsAt: Number.isFinite(+src.optsAt) ? Math.max(0, +src.optsAt) : 0,
    };
  }

  // 兼容旧版 localStorage 的 wrong:{id:{n,pick,at}} / wrong:{id:n} 结构，统一迁移到新版状态。
  function normalizeState(raw) {
    const src = (raw && typeof raw === 'object') ? raw : {};
    const s = {
      version: 2,
      attempts: objCopy(src.attempts),
      wrong: {},
      right: objCopy(src.right),
      done: objCopy(src.done),
      revealed: objCopy(src.revealed),
      types: Array.isArray(src.types) ? src.types.filter(t => TYPE_DEFS.some(x => x[0] === t)) : [],
      collection: ['all', 'remain', 'wrong', 'wrongRemain', 'hot'].includes(src.collection) ? src.collection : 'all',
      mode: ['mem', 'quiz', 'exam'].includes(src.mode) ? src.mode : 'mem',
      kw: typeof src.kw === 'string' ? src.kw : '',
      // 章节筛选为单值；知识点筛选为多选数组，过滤非法 key 并去重（顺序保留）。
      chapter: typeof src.chapter === 'string' && CHAPTER_KEY_RE.test(src.chapter) ? src.chapter : '',
      points: Array.isArray(src.points)
        ? Array.from(new Set(src.points.filter(p => typeof p === 'string' && POINT_KEY_RE.test(p))))
        : [],
      modeTipDismissed: !!src.modeTipDismissed,
      idx: Number.isFinite(+src.idx) ? Math.max(0, +src.idx) : 0,
      picks: objCopy(src.picks),
      order: src.order === 'rand' ? 'rand' : 'seq',
      wrongSort: ['wrong', 'rate', 'recent', 'id'].includes(src.wrongSort) ? src.wrongSort : 'wrong',
      exam: src.exam && typeof src.exam === 'object' ? src.exam : null,
      shuffleNonce: Number.isFinite(+src.shuffleNonce) ? +src.shuffleNonce : 0,
      ui: normalizeUi(src.ui),
      // 刷题行为配置（答对是否移出错题集），随记录同步。
      opts: normalizeOpts(src.opts),
    };
    migrateLegacyWrong(src, s);
    normalizeAttempts(s);
    return s;
  }

  // 旧存档里 wrong 条目可能是数字或 {n,pick,at}，迁移为新结构并补齐尝试次数。
  function migrateLegacyWrong(src, s) {
    const oldWrong = (src.wrong && typeof src.wrong === 'object') ? src.wrong : {};
    Object.keys(oldWrong).forEach(id => {
      const v = oldWrong[id];
      const legacy = typeof v === 'number' || (v && typeof v === 'object' && 'n' in v);
      const n = typeof v === 'number' ? v : (v && +v.n) || 0;
      const at = (v && v.at) || 0;
      const pick = (v && v.pick) || '';
      s.wrong[id] = {pick, at};
      if (legacy) {
        const oldAttempt = s.attempts[id];
        if (!oldAttempt || !oldAttempt.total) {
          s.attempts[id] = {total: Math.max(n, 0), wrong: Math.max(n, 0), lastWrongAt: at, lastPick: pick};
        }
      }
    });
  }

  // 所有 attempts 条目都补齐四个字段并转成非负数字，避免脏数据导致统计出错。
  function normalizeAttempts(s) {
    Object.keys(s.attempts).forEach(id => {
      const a = s.attempts[id] || {};
      s.attempts[id] = {
        total: Math.max(0, +a.total || 0),
        wrong: Math.max(0, +a.wrong || 0),
        lastWrongAt: +a.lastWrongAt || 0,
        lastPick: a.lastPick || '',
      };
    });
  }

  // 是否已有真实学习数据（作答次数、错题或用户改过的界面配置），用于判断首次同步要不要上传。
  function hasData(s) {
    return !!(s && (Object.keys(s.attempts || {}).length > 0 || Object.keys(s.wrong || {}).length > 0
      || (s.ui && +s.ui.updatedAt > 0)));
  }

  // 手动计算 UTF-8 字节数，避免依赖 TextEncoder（旧浏览器 / 假 DOM 测试环境没有）。
  function utf8ByteLength(str) {
    let bytes = 0;
    for (let i = 0; i < str.length; i++) {
      const code = str.charCodeAt(i);
      if (code < 0x80) bytes += 1;
      else if (code < 0x800) bytes += 2;
      else if (code >= 0xD800 && code <= 0xDBFF) { bytes += 4; i++; } // 代理对算一个 4 字节字符
      else bytes += 3;
    }
    return bytes;
  }

  // 状态 JSON 的 UTF-8 字节数，与服务端配额计算口径保持一致。
  function stateSizeBytes(state) {
    return utf8ByteLength(JSON.stringify(state));
  }

  // 合并同一道题的作答统计：次数与最近错题时间取较大值，最后选择跟随最近一次作答。
  function mergeAttempt(x, y) {
    if (!x) return Object.assign({}, y);
    if (!y) return Object.assign({}, x);
    const newer = y.lastWrongAt > x.lastWrongAt ? y : x;
    return {
      total: Math.max(x.total, y.total),
      wrong: Math.max(x.wrong, y.wrong),
      lastWrongAt: Math.max(x.lastWrongAt, y.lastWrongAt),
      lastPick: newer.lastPick || x.lastPick || '',
    };
  }

  // 深拷贝界面配置，避免合并后两端对象互相引用。
  function copyUi(ui) {
    return ui ? {compact: !!ui.compact, modules: Object.assign({}, ui.modules), updatedAt: +ui.updatedAt || 0} : null;
  }

  // 合并界面配置：updatedAt 更新的一边生效；时间相同保留本机。
  function pickNewerUi(localUi, cloudUi) {
    if (!localUi) return copyUi(cloudUi);
    if (!cloudUi) return copyUi(localUi);
    return (+cloudUi.updatedAt || 0) > (+localUi.updatedAt || 0) ? copyUi(cloudUi) : copyUi(localUi);
  }

  // 深拷贝行为配置，避免合并后两端对象互相引用。
  function copyOpts(o) {
    const n = normalizeOpts(o);
    return {dropWrongOnCorrect: n.dropWrongOnCorrect, optsAt: n.optsAt};
  }

  // 合并行为配置：optsAt 更新的一边生效；时间相同保留本机（与 pickNewerUi 同策略）。
  function pickNewerOpts(localOpts, cloudOpts) {
    const a = normalizeOpts(localOpts);
    const b = normalizeOpts(cloudOpts);
    return b.optsAt > a.optsAt ? copyOpts(b) : copyOpts(a);
  }

  // 按题合并本机与云端记录：进度统计取并集；界面/当前题号等设置保留本机，界面配置取最近修改的一边。
  function mergeStates(localRaw, cloudRaw) {
    const a = normalizeState(localRaw);
    const b = normalizeState(cloudRaw);
    const out = normalizeState(a);
    // 1) attempts：统计取较大值
    new Set([...Object.keys(a.attempts), ...Object.keys(b.attempts)]).forEach(id => {
      out.attempts[id] = mergeAttempt(a.attempts[id], b.attempts[id]);
    });
    // 先定行为配置：规则 2 的错题丢弃策略依赖合并后的 dropWrongOnCorrect。
    out.opts = pickNewerOpts(a.opts, b.opts);
    // 2) wrong / right：任一端已标记「会」就算已掌握；错题条目是否随答对丢弃取决于设置开关
    out.wrong = {};
    out.right = {};
    new Set([...Object.keys(a.wrong), ...Object.keys(b.wrong), ...Object.keys(a.right), ...Object.keys(b.right)]).forEach(id => {
      if (a.right[id] || b.right[id]) {
        out.right[id] = 1;
        // 「答对后自动移出错题集」开启（默认）才丢弃 wrong 条目；
        // 关闭时保留较新的 wrong 条目，否则跨设备同步会抹掉用户想保留的错题。
        if (out.opts.dropWrongOnCorrect) return;
      }
      const wa = a.wrong[id];
      const wb = b.wrong[id];
      if (!wa && !wb) return;
      out.wrong[id] = Object.assign({}, (wb && (!wa || (wb.at || 0) > (wa.at || 0))) ? wb : wa);
    });
    // 3) done：优先级 1（答对）> 'reveal'（已看答案）> 0（答错）
    const doneRank = v => v === 1 ? 3 : (v === 'reveal' ? 2 : (v === 0 ? 1 : 0));
    out.done = {};
    new Set([...Object.keys(a.done), ...Object.keys(b.done)]).forEach(id => {
      out.done[id] = doneRank(b.done[id]) > doneRank(a.done[id]) ? b.done[id] : a.done[id];
    });
    // 4) revealed：取并集
    out.revealed = Object.assign({}, a.revealed, b.revealed);
    // 5) ui：界面配置取最近修改的一边，避免合并时丢失另一台设备刚改的设置
    out.ui = pickNewerUi(a.ui, b.ui);
    return out;
  }

  global.QuizCore = {
    TYPE_DEFS, UI_MODULE_KEYS, objCopy, normalizeUi, normalizeOpts, normalizeState, hasData,
    utf8ByteLength, stateSizeBytes, mergeStates,
  };
})(typeof window !== 'undefined' ? window : globalThis);
