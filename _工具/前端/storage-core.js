// 存储核心模块：学习记录的结构规范化、按题合并算法与序列化大小计算。
// 不访问 localStorage / 网络，方便在 Node 里单独做单元测试。
(function (global) {
  'use strict';
  const TYPE_DEFS = [['single', '单选'], ['multi', '多选'], ['judge', '判断'], ['short', '简答/其他']];

  // 只保留需要的字段并做深拷贝，避免旧存档字段互相污染。
  function objCopy(v) {
    return (v && typeof v === 'object' && !Array.isArray(v)) ? JSON.parse(JSON.stringify(v)) : {};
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
      modeTipDismissed: !!src.modeTipDismissed,
      idx: Number.isFinite(+src.idx) ? Math.max(0, +src.idx) : 0,
      picks: objCopy(src.picks),
      order: src.order === 'rand' ? 'rand' : 'seq',
      wrongSort: ['wrong', 'rate', 'recent', 'id'].includes(src.wrongSort) ? src.wrongSort : 'wrong',
      exam: src.exam && typeof src.exam === 'object' ? src.exam : null,
      shuffleNonce: Number.isFinite(+src.shuffleNonce) ? +src.shuffleNonce : 0,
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

  // 是否已有真实学习数据（作答次数或错题），用于判断新用户首次同步要不要上传。
  function hasData(s) {
    return !!(s && (Object.keys(s.attempts || {}).length > 0 || Object.keys(s.wrong || {}).length > 0));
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

  // 按题合并本机与云端记录：进度统计取并集；界面/当前题号等设置保留本机。
  function mergeStates(localRaw, cloudRaw) {
    const a = normalizeState(localRaw);
    const b = normalizeState(cloudRaw);
    const out = normalizeState(a);
    // 1) attempts：统计取较大值
    new Set([...Object.keys(a.attempts), ...Object.keys(b.attempts)]).forEach(id => {
      out.attempts[id] = mergeAttempt(a.attempts[id], b.attempts[id]);
    });
    // 2) wrong / right：任一端已标记「会」就算已掌握，否则保留较新的错题记录
    out.wrong = {};
    out.right = {};
    new Set([...Object.keys(a.wrong), ...Object.keys(b.wrong), ...Object.keys(a.right), ...Object.keys(b.right)]).forEach(id => {
      if (a.right[id] || b.right[id]) { out.right[id] = 1; return; }
      const wa = a.wrong[id];
      const wb = b.wrong[id];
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
    return out;
  }

  global.QuizCore = { TYPE_DEFS, objCopy, normalizeState, hasData, utf8ByteLength, stateSizeBytes, mergeStates };
})(typeof window !== 'undefined' ? window : globalThis);
