// 混合存储模块：本地始终写 localStorage；登录后通过手动同步与云端交换记录。
// 同步元数据单独存 <LS>::cloud，不改动原有学习记录结构；用版本号做冲突检测。
import { QuizCore } from './core.js';

const global = globalThis;
  'use strict';

  // 创建按科目维度的同步管理器；依赖通过参数注入，方便单元测试替换网络与存储。
  function createSyncManager(opts) {
    const adapter = opts.adapter;
    const subject = opts.subject || '';
    const getState = opts.getState;
    const applyState = opts.applyState;
    const storage = opts.storage || global.localStorage;
    const now = opts.now || (() => Date.now());
    const Core = QuizCore;
    const metaKey = (opts.localKey || 'xxtquiz') + '::cloud';
    const normalize = opts.normalize || (Core && Core.normalizeState) || (x => x);
    const merge = opts.merge || (Core && Core.mergeStates) || (a => a);
    const hasData = opts.hasData || (Core && Core.hasData) || (() => false);

    // 读取同步元数据：{user, version, dirty, syncedAt, nextSyncAt, sizeBytes}；损坏时当作没有。
    function readMeta() {
      try {
        const m = JSON.parse(storage.getItem(metaKey) || 'null');
        return (m && typeof m === 'object') ? m : null;
      } catch (e) { return null; }
    }

    // 写入同步元数据；localStorage 写满时静默失败，不阻断本地刷题。
    function writeMeta(meta) {
      try { storage.setItem(metaKey, JSON.stringify(meta)); } catch (e) {}
    }

    // 登录或恢复会话后调用：按用户 ID 识别同一账号（支持改名），旧存档没有 ID 时按用户名兼容；
    // 同一用户保留原版本/脏标记并补写 user/userId，换用户则重新开始（本地有数据视为未上传）。
    function ensureMeta(username, hasLocalData, userId) {
      const cur = readMeta();
      const uid = Number(userId) > 0 ? Number(userId) : 0;
      const same = !!(cur && ((cur.userId && uid) ? cur.userId === uid : cur.user === username));
      if (same) {
        const next = Object.assign({}, cur, {user: username});
        if (uid) next.userId = uid;
        writeMeta(next);
        return next;
      }
      const meta = {user: username, version: 0, dirty: !!hasLocalData, syncedAt: 0, sizeBytes: 0};
      if (uid) meta.userId = uid;
      writeMeta(meta);
      return meta;
    }

    // 本地记录发生变化时调用：只有已登录过（存在元数据）才标记为未上传。
    function markDirty() {
      const meta = readMeta();
      if (!meta || !meta.user) return;
      meta.dirty = true;
      writeMeta(meta);
    }

    // 清除同步元数据（账号切换或手动重置时使用）。
    function clearMeta() {
      try { storage.removeItem(metaKey); } catch (e) {}
    }

    // 同步成功后把元数据更新为云端版本号并清除脏标记；保留 userId 与下次自动同步时间戳。
    function setSynced(meta, record) {
      const ts = now();
      const out = {
        user: meta.user,
        version: record.version,
        dirty: false,
        syncedAt: ts,
        sizeBytes: record.size_bytes || 0,
      };
      if (lastIntervalMs > 0) out.nextSyncAt = ts + lastIntervalMs;
      else if (Number(meta.nextSyncAt) > 0) out.nextSyncAt = Number(meta.nextSyncAt);
      if (meta.userId) out.userId = meta.userId;
      writeMeta(out);
    }

    // 写入下次自动同步时间戳（跨刷新/多标签共享）；未登录时不写。
    function setNextSyncAt(ts) {
      const meta = readMeta();
      if (!meta || !meta.user) return;
      meta.nextSyncAt = Math.max(0, Math.round(Number(ts) || 0));
      writeMeta(meta);
    }

    // 构造带云端记录附件的 409 冲突错误，界面据此弹出三选一。
    function conflictError(record) {
      const err = new Error('云端记录已被其他设备更新');
      err.name = 'CloudError';
      err.status = 409;
      err.code = 'conflict';
      err.record = record || null;
      return err;
    }

    // 未登录时直接拒绝同步类操作。
    function requireMeta() {
      const meta = readMeta();
      if (!meta || !meta.user) throw new Error('请先登录云同步账号');
      return meta;
    }

    // 读取云端记录；没有记录时返回 null。
    async function fetchCloud() {
      const data = await adapter.getRecord(subject);
      return (data && data.record) || null;
    }

    // 以 baseVersion 为乐观锁基准上传 state，成功后更新元数据并返回云端记录。
    async function push(state, baseVersion, meta) {
      const data = await adapter.putRecord(subject, {state, base_version: baseVersion});
      const record = (data && data.record) || {version: baseVersion + 1, size_bytes: 0};
      setSynced(meta, record);
      return record;
    }

    // 强制上传：先取云端当前版本作为基准覆盖云端（本机覆盖云端）。
    async function upload() {
      const meta = requireMeta();
      const cloud = await fetchCloud();
      const record = await push(getState(), cloud ? cloud.version : 0, meta);
      return {status: 'uploaded', version: record.version, sizeBytes: record.size_bytes};
    }

    // 强制下载：用云端记录覆盖本机（调用方应先让用户确认）。
    async function download() {
      const meta = requireMeta();
      const cloud = await fetchCloud();
      if (!cloud) {
        const err = new Error('云端还没有学习记录');
        err.code = 'empty_cloud';
        throw err;
      }
      applyState(normalize(cloud.state));
      setSynced(meta, cloud);
      return {status: 'downloaded', version: cloud.version, sizeBytes: cloud.size_bytes};
    }

    // 智能同步：按版本号与脏标记决定上传、下载、已是最新或进入冲突处理。
    async function sync() {
      const meta = requireMeta();
      const localState = getState();
      const cloud = await fetchCloud();
      if (!cloud) {
        if (!meta.dirty && !hasData(localState)) return {status: 'empty'};
        const record = await push(localState, 0, meta);
        return {status: 'uploaded', version: record.version, sizeBytes: record.size_bytes};
      }
      if (meta.version === cloud.version) {
        if (!meta.dirty) return {status: 'latest', version: cloud.version};
        const record = await push(localState, cloud.version, meta);
        return {status: 'uploaded', version: record.version, sizeBytes: record.size_bytes};
      }
      // 云端比本机新且本机没有未上传改动：直接下载覆盖
      if (!meta.dirty && cloud.version > meta.version) {
        applyState(normalize(cloud.state));
        setSynced(meta, cloud);
        return {status: 'downloaded', version: cloud.version, sizeBytes: cloud.size_bytes};
      }
      // 两边都有改动（或云端版本异常回退）：交给用户三选一
      return {status: 'conflict', cloudRecord: cloud};
    }

    // 按用户选择处理冲突：cloud=云端覆盖本地，local=本地覆盖云端，merge=按题合并后上传。
    // options.auto（自动同步触发）会把来源透传给 applyState，供调用方决定是否轻量回写、不重载视图。
    async function resolveConflict(choice, conflict, options) {
      const meta = requireMeta();
      const cloud = conflict && conflict.cloudRecord;
      if (!cloud) throw new Error('缺少云端记录，请重新同步');
      if (choice === 'cloud') {
        applyState(normalize(cloud.state));
        setSynced(meta, cloud);
        return {status: 'downloaded', version: cloud.version, sizeBytes: cloud.size_bytes};
      }
      if (choice === 'local') {
        const record = await push(getState(), cloud.version, meta);
        return {status: 'uploaded', version: record.version, sizeBytes: record.size_bytes};
      }
      if (choice === 'merge') {
        const merged = normalize(merge(getState(), cloud.state));
        applyState(merged, (options && options.auto) ? {source: 'auto-merge'} : {source: 'manual'});
        const record = await push(merged, cloud.version, meta);
        return {status: 'merged', version: record.version, sizeBytes: record.size_bytes};
      }
      throw new Error('未知的冲突处理方式');
    }

    let autoTimer = null; // 自动同步单次 setTimeout（无定时器环境保持 null）
    let autoBusy = false; // 防止上一轮自动同步未完成时重叠发起下一轮
    let autoActive = false; // 停止标记：防止在途异步 tick 结束后重新挂载定时器
    let lastIntervalMs = 0; // 当前生效的自动同步间隔（毫秒）

    // 本地是否有「已登录且待上传」的改动：自动同步只在 dirty 时才会真正发请求。
    function autoSyncPending() {
      const meta = readMeta();
      return !!(meta && meta.user && meta.dirty);
    }

    // 自动同步单次执行：未登录/不脏时不请求云端；遇到云端更新自动按题合并；
    // 失败时抛出由调用方（定时器 onResult 或测试）处理；返回同步结果或 null。
    async function autoSyncTick() {
      if (autoBusy || !autoSyncPending()) return null;
      autoBusy = true;
      try {
        let res = await sync();
        if (res && res.status === 'conflict') res = await resolveConflict('merge', res, {auto: true});
        return res;
      } finally { autoBusy = false; }
    }

    // 按 localStorage 中的 nextSyncAt 规划下一次自动同步：
    // 跨刷新保留剩余等待时间；首次访问或已过期且有改动时立即检查；多标签页靠最新 nextSyncAt 去重。
    function scheduleAutoSync(opts) {
      stopAutoSync();
      if (typeof setTimeout !== 'function') return null;
      const everyMs = Math.max(1000, Number(opts && opts.intervalMs) || 5 * 60000);
      const reset = !!(opts && opts.reset);
      const onResult = opts && typeof opts.onResult === 'function' ? opts.onResult : null;
      lastIntervalMs = everyMs;
      autoActive = true;

      const arm = (delayMs) => {
        if (!autoActive) return null;
        if (autoTimer != null && typeof clearTimeout === 'function') clearTimeout(autoTimer);
        const wait = Math.max(0, Math.round(delayMs));
        autoTimer = setTimeout(() => {
          autoTimer = null;
          if (!autoActive) return;
          const fresh = readMeta();
          const curNow = now();
          const nextAt = Number(fresh && fresh.nextSyncAt) || 0;
          // 另一标签页刚同步过并推进了 nextSyncAt：跳过本轮重复请求，顺延至新时间戳。
          if (nextAt > curNow + 50) {
            arm(nextAt - curNow);
            return;
          }
          // 先抢占下一轮时间戳，降低多标签并发重复上传的概率。
          setNextSyncAt(curNow + everyMs);
          autoSyncTick()
            .then(res => { if (res && onResult) onResult(null, res); })
            .catch(err => { if (onResult) onResult(err, null); })
            .finally(() => {
              if (!autoActive) return;
              const after = readMeta();
              const target = Number(after && after.nextSyncAt) || (now() + everyMs);
              arm(Math.max(1000, Math.min(everyMs, target - now())));
            });
        }, wait);
        return autoTimer;
      };

      const curNow = now();
      const meta = readMeta();
      const storedNext = Number(meta && meta.nextSyncAt) || 0;
      if (reset) {
        setNextSyncAt(curNow + everyMs);
        return arm(everyMs);
      }
      if (!storedNext) {
        // 首次访问无时间戳：若本地已有未上传改动则立即触发一轮，否则预约一个完整周期。
        if (autoSyncPending()) return arm(0);
        setNextSyncAt(curNow + everyMs);
        return arm(everyMs);
      }
      if (storedNext > curNow + everyMs) {
        // 周期调短或系统时钟回调：夹紧到当前间隔上限，避免长时间卡住不同步。
        setNextSyncAt(curNow + everyMs);
        return arm(everyMs);
      }
      return arm(Math.max(0, storedNext - curNow));
    }

    // 停止自动同步定时器（切科/退出/关闭自动备份时调用）。
    function stopAutoSync() {
      autoActive = false;
      if (autoTimer != null && typeof clearTimeout === 'function') clearTimeout(autoTimer);
      autoTimer = null;
    }

    return {
      metaKey, readMeta, ensureMeta, markDirty, clearMeta, setNextSyncAt,
      sync, upload, download, resolveConflict,
      autoSyncTick, scheduleAutoSync, stopAutoSync,
    };
  }

  export const QuizHybrid = {createSyncManager};
