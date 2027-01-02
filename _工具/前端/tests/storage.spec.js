// 存储核心与科目隔离：规范化、按题合并、旧中文键迁移、本地滚动快照。
import { describe, expect, it, vi } from 'vitest';
import { QuizCore } from '../utils/storage/core.js';
import { QuizLocal } from '../utils/storage/local.js';
import { legacyLocalKeys, lsKeyFor, migrateLocalKeys } from '../stores/catalog.js';
import { LAST_SUBJECT_KEY } from '../utils/constants.js';
import { readLastSubjectKey, writeLastSubjectKey } from '../utils/runtime.js';

const base = () => QuizCore.normalizeState({});

describe('normalizeState', () => {
  it('补齐默认口径并丢弃脏值', () => {
    const s = QuizCore.normalizeState({ mode: 'nope', collection: 'x', order: 'random', wrongSort: 'zzz', idx: -5, kw: 1 });
    expect(s.mode).toBe('mem');
    expect(s.collection).toBe('all');
    expect(s.order).toBe('seq');
    expect(s.wrongSort).toBe('wrong');
    expect(s.idx).toBe(0);
    expect(s.kw).toBe('');
    expect(s.sync).toEqual({ auto: true, everyMin: 5, snaps: 10, syncAt: 0 });
    expect(s.opts).toEqual({
      dropWrongOnCorrect: true,
      answerMode: 'lenient',
      shortAnswerCheckMode: 'loose',
      shortAnswerCheckModeAt: 0,
      shuffleOptions: true,
      autoSpeakWord: true,
      autoSpeakSentence: false,
      requeueScope: 'wrongRemain',
      requeueCollections: ['wrongRemain', 'remain'],
      requeueBase: 6,
      requeueMultiplier: 2,
      requeueMaxRetries: 2,
      ai: {
        mode: 'browser',
        browserPlatformId: 'deepseek',
        apiPlatformId: 'deepseek',
        apiProfiles: {},
        promptTemplate: '',
        followUpPromptTemplate: '',
        alwaysNewSession: false,
        skipBrowserNotice: false,
        compactOnReuse: true,
        autoAskOnOpen: false,
        savedSessionUrls: {},
      },
      optsAt: 0,
    });
  });

  it('错题间隔重练配置校验：多选集合、重练次数 1–5、旧字段兼容、脏值回落', () => {
    const ok = QuizCore.normalizeState({
      opts: { requeueCollections: ['remain', 'hot', 'bad', 'remain'], requeueBase: 8, requeueMultiplier: 2.5, requeueMaxRetries: 4, optsAt: 3 },
    });
    expect(ok.opts.requeueCollections).toEqual(['remain', 'hot']);
    expect(ok.opts.requeueBase).toBe(8);
    expect(ok.opts.requeueMultiplier).toBe(2.5);
    expect(ok.opts.requeueMaxRetries).toBe(4);
    const legacyAll = QuizCore.normalizeState({ opts: { requeueScope: 'all' } });
    expect(legacyAll.opts.requeueCollections).toEqual(['wrongRemain', 'remain', 'all', 'wrong', 'hot']);
    const legacyOff = QuizCore.normalizeState({ opts: { requeueScope: 'off' } });
    expect(legacyOff.opts.requeueCollections).toEqual([]);
    const bad = QuizCore.normalizeState({
      opts: { requeueScope: 'bad', requeueBase: 0, requeueMultiplier: 9, requeueMaxRetries: 99 },
    });
    expect(bad.opts.requeueCollections).toEqual(['wrongRemain', 'remain']);
    expect(bad.opts.requeueBase).toBe(6);
    expect(bad.opts.requeueMultiplier).toBe(2);
    expect(bad.opts.requeueMaxRetries).toBe(2);
  });

  it('copyOpts 合并时保留发音开关与错题重练字段', () => {
    const merged = QuizCore.mergeSettings(
      QuizCore.normalizeSettings({ opts: { autoSpeakWord: true, autoSpeakSentence: false, requeueCollections: ['wrongRemain'], optsAt: 10 } }),
      QuizCore.normalizeSettings({ opts: { autoSpeakWord: false, autoSpeakSentence: true, requeueCollections: ['remain', 'hot'], requeueBase: 4, optsAt: 20 } }),
    );
    expect(merged.opts.autoSpeakWord).toBe(false);
    expect(merged.opts.autoSpeakSentence).toBe(true);
    expect(merged.opts.requeueCollections).toEqual(['remain', 'hot']);
    expect(merged.opts.requeueBase).toBe(4);
  });

  it('选项乱序开关：旧存档缺省回落 true，显式 false 保留，脏值回落 true', () => {
    const legacy = QuizCore.normalizeState({ opts: { dropWrongOnCorrect: false, answerMode: 'strict', optsAt: 5 } });
    expect(legacy.opts.shuffleOptions).toBe(true);
    expect(legacy.opts.dropWrongOnCorrect).toBe(false);
    const off = QuizCore.normalizeState({ opts: { shuffleOptions: false, optsAt: 9 } });
    expect(off.opts.shuffleOptions).toBe(false);
    expect(QuizCore.normalizeState({ opts: { shuffleOptions: 'false' } }).opts.shuffleOptions).toBe(true);
    expect(QuizCore.normalizeState({ opts: { shuffleOptions: 0 } }).opts.shuffleOptions).toBe(true);
  });

  it('兼容旧版 wrong 数字结构并补齐尝试次数', () => {
    const s = QuizCore.normalizeState({ wrong: { 1: 3, 2: { pick: 'B', at: 5 } }, notes: { 1: '文本', 2: 7, 3: '' } });
    expect(s.wrong[1]).toEqual({ pick: '', at: 0 });
    expect(s.attempts[1]).toMatchObject({ total: 3, wrong: 3 });
    expect(s.wrong[2]).toEqual({ pick: 'B', at: 5 });
    expect(s.notes).toEqual({ 1: '文本' });
  });

  it('sync 只接受白名单间隔与 1–10 份快照', () => {
    expect(QuizCore.normalizeSync({ everyMin: 7, snaps: 99 }).everyMin).toBe(5);
    expect(QuizCore.normalizeSync({ everyMin: 15, snaps: 3 }).snaps).toBe(3);
    expect(QuizCore.normalizeSync({ everyMin: 30, snaps: 0 }).snaps).toBe(10);
  });

  it('标签筛选只保留合法 key', () => {
    const s = QuizCore.normalizeState({ chapter: 'BAD KEY!', points: ['p1', '', 3, 'p1'] });
    expect(s.chapter).toBe('');
    expect(s.points).toEqual(['p1']);
  });
});

describe('mergeStates', () => {
  it('答题并集、wrong 取较新、opts 按 optsAt 新者胜', () => {
    const mine = QuizCore.normalizeState({ attempts: { 1: { total: 2, wrong: 1 } }, right: { 1: 1 }, wrong: {}, opts: { dropWrongOnCorrect: true, answerMode: 'lenient', optsAt: 10 } });
    const theirs = QuizCore.normalizeState({
      attempts: { 1: { total: 3, wrong: 2 }, 2: { total: 1, wrong: 0 } },
      right: { 2: 1 },
      wrong: { 3: { pick: 'A', at: 99 } },
      opts: { dropWrongOnCorrect: false, answerMode: 'strict', optsAt: 20 },
    });
    const out = QuizCore.mergeStates(mine, theirs);
    expect(out.attempts[1].total).toBe(3);
    expect(out.attempts[2].total).toBe(1);
    expect(out.right[2]).toBe(1);
    expect(out.wrong[3]).toBeTruthy();
    expect(out.opts.dropWrongOnCorrect).toBe(false);
    expect(out.opts.answerMode).toBe('strict');
  });

  it('optsAt 相同时保留本机设置', () => {
    const mine = QuizCore.normalizeState({ opts: { dropWrongOnCorrect: false, answerMode: 'strict', optsAt: 7 } });
    const theirs = QuizCore.normalizeState({ opts: { dropWrongOnCorrect: true, answerMode: 'lenient', optsAt: 7 } });
    const out = QuizCore.mergeStates(mine, theirs);
    expect(out.opts.answerMode).toBe('strict');
  });

  it('mergeStates 的选项乱序开关也按 optsAt 新者胜', () => {
    const mine = QuizCore.normalizeState({ opts: { shuffleOptions: false, optsAt: 10 } });
    const theirs = QuizCore.normalizeState({ opts: { shuffleOptions: true, optsAt: 20 } });
    expect(QuizCore.mergeStates(mine, theirs).opts.shuffleOptions).toBe(true);
    const older = QuizCore.normalizeState({ opts: { shuffleOptions: true, optsAt: 5 } });
    const newerOff = QuizCore.normalizeState({ opts: { shuffleOptions: false, optsAt: 8 } });
    expect(QuizCore.mergeStates(older, newerOff).opts.shuffleOptions).toBe(false);
    const sameAtMine = QuizCore.normalizeState({ opts: { shuffleOptions: false, optsAt: 8 } });
    expect(QuizCore.mergeStates(sameAtMine, older).opts.shuffleOptions).toBe(false);
  });

  it('答对默认清掉错题条目，关闭开关时保留', () => {
    const a = QuizCore.normalizeState({ right: { 1: 1 }, wrong: { 1: { pick: 'B', at: 10 } } });
    const b = QuizCore.normalizeState({ right: { 1: 1 }, wrong: { 1: { pick: 'B', at: 20 } } });
    expect(QuizCore.mergeStates(a, b).wrong[1]).toBeUndefined();
    const keep = QuizCore.normalizeState({ opts: { dropWrongOnCorrect: false, answerMode: 'lenient', optsAt: 1 } });
    expect(QuizCore.mergeStates(Object.assign(keep, { right: a.right, wrong: a.wrong }), b).wrong[1]).toBeTruthy();
  });
});

describe('hasData 与本地存储', () => {
  it('只有草稿也算有记录', () => {
    expect(QuizCore.hasData(base())).toBe(false);
    expect(QuizCore.hasData(QuizCore.normalizeState({ notes: { 1: 'x' } }))).toBe(true);
  });

  it('createLocalAdapter 读写同一键并容忍脏 JSON', () => {
    const store = { data: {}, getItem(k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; }, setItem(k, v) { this.data[k] = String(v); }, removeItem(k) { delete this.data[k]; } };
    const adapter = QuizLocal.createLocalAdapter('xxtquiz::t', store);
    expect(adapter.load()).toBeFalsy();
    adapter.save({ idx: 3, notes: { 1: '草稿' } });
    expect(adapter.load().idx).toBe(3);
    store.data['xxtquiz::t'] = '{坏 JSON';
    expect(adapter.load()).toBeFalsy();
  });
});

describe('旧存储键迁移', () => {
  const subject = { key: 'bigdata', name: '大数据分析' };
  const catalog = [subject, { key: 'xi-econ', name: '习近平经济思想概论' }];

  function memStore(init) {
    return { data: Object.assign({}, init), getItem(k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; }, setItem(k, v) { this.data[k] = String(v); }, removeItem(k) { delete this.data[k]; } };
  }

  it('只复制不删除旧键', () => {
    const store = memStore({ 'xxtquiz::大数据分析 · 期末刷题': '{"idx":9}', 'xxtquiz::大数据分析 · 期末刷题::cloud': '{"v":1}' });
    const moved = migrateLocalKeys(subject, store, catalog);
    expect(store.getItem(lsKeyFor(subject))).toBe('{"idx":9}');
    expect(store.getItem('xxtquiz::大数据分析 · 期末刷题')).toBe('{"idx":9}');
    expect(moved).toContain('xxtquiz::大数据分析 · 期末刷题::cloud');
    expect(store.getItem('xxtquiz::bigdata::cloud')).toBe('{"v":1}');
  });

  it('旧共享键只归 bigdata，其它科目不冒领', () => {
    expect(legacyLocalKeys(subject, catalog)).toContain('xxtquiz::期末考试 · 期末刷题');
    const other = legacyLocalKeys({ key: 'english', name: '英语' }, catalog);
    expect(other).toEqual(['xxtquiz::英语 · 期末刷题']);
  });

  it('已有新键时不覆盖', () => {
    const store = memStore({ 'xxtquiz::bigdata': '{"idx":1}', 'xxtquiz::大数据分析 · 期末刷题': '{"idx":9}' });
    migrateLocalKeys(subject, store, catalog);
    expect(store.getItem('xxtquiz::bigdata')).toBe('{"idx":1}');
  });
});

describe('本地滚动快照', () => {
  function memStore() {
    return { data: {}, getItem(k) { return Object.prototype.hasOwnProperty.call(this.data, k) ? this.data[k] : null; }, setItem(k, v) { this.data[k] = String(v); }, removeItem(k) { delete this.data[k]; }, key(i) { return Object.keys(this.data)[i]; }, get length() { return Object.keys(this.data).length; } };
  }

  it('环形保留、内容相同去重', () => {
    const store = memStore();
    const snaps = QuizCore.createSnapshotStore(store, 'xxtquiz::t');
    for (let i = 0; i < 12; i++) snaps.write({ idx: i });
    const list = snaps.list();
    expect(list.length).toBeLessThanOrEqual(10);
    const before = list.length;
    snaps.write({ idx: 11 });
    snaps.write({ idx: 11 });
    expect(snaps.list().length).toBeLessThanOrEqual(before + 1);
    expect(list[0].slot).toBeGreaterThan(-1);
  });

  it('readText 能取回快照正文', () => {
    const store = memStore();
    const snaps = QuizCore.createSnapshotStore(store, 'xxtquiz::t');
    const res = snaps.write({ idx: 4, notes: { 1: 'x' } });
    expect(res.added).toBe(true);
    const text = snaps.readText(res.slot);
    expect(JSON.parse(text).idx).toBe(4);
  });
});

describe('最后答题科目本地记录', () => {
  it('正常读写仅落在 xxtquiz::last-subject，空值不写', () => {
    localStorage.clear();
    expect(readLastSubjectKey()).toBe('');
    expect(writeLastSubjectKey('')).toBe(false);
    expect(localStorage.getItem(LAST_SUBJECT_KEY)).toBe(null);
    expect(writeLastSubjectKey(' xi-econ ')).toBe(true);
    expect(localStorage.getItem(LAST_SUBJECT_KEY)).toBe('xi-econ');
    expect(localStorage.length).toBe(1);
    expect(readLastSubjectKey()).toBe('xi-econ');
    localStorage.setItem(LAST_SUBJECT_KEY, ' xi-econ ');
    expect(readLastSubjectKey()).toBe('xi-econ');
    localStorage.setItem(LAST_SUBJECT_KEY, '   ');
    expect(readLastSubjectKey()).toBe('');
    localStorage.clear();
  });

  it('存储异常时读写静默回退', () => {
    const getSpy = vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('denied'); });
    expect(readLastSubjectKey()).toBe('');
    getSpy.mockRestore();
    const setSpy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('quota'); });
    expect(writeLastSubjectKey('a')).toBe(false);
    setSpy.mockRestore();
  });
});

describe('全局共用配置规范化与合并', () => {
  it('按分组时间戳独立合并，并保留 ui 重置时间戳', () => {
    const a = QuizCore.normalizeSettings({
      opts: { shuffleOptions: false, answerMode: 'lenient', optsAt: 200 },
      sync: { auto: true, everyMin: 5, snaps: 10, syncAt: 100 },
      ui: { compact: true, modules: { stat: false }, updatedAt: 100 },
      modeTipDismissed: false,
      modeTipAt: 100,
    });
    const b = QuizCore.normalizeSettings({
      opts: { shuffleOptions: true, answerMode: 'strict', optsAt: 100 },
      sync: { auto: false, everyMin: 15, snaps: 10, syncAt: 300 },
      ui: null,
      uiAt: 400,
      modeTipDismissed: true,
      modeTipAt: 250,
    });
    const merged = QuizCore.mergeSettings(a, b);
    expect(merged.opts.shuffleOptions).toBe(false);
    expect(merged.sync.auto).toBe(false);
    expect(merged.sync.everyMin).toBe(15);
    expect(merged.ui).toBeNull();
    expect(merged.uiAt).toBe(400);
    expect(merged.modeTipDismissed).toBe(true);
    expect(merged.shortcutHelpDismissed).toBe(false);
    expect(merged.shortcutHelpAt).toBe(0);
    expect(QuizCore.hasSettingsData(merged)).toBe(true);
    expect(QuizCore.hasSettingsData(QuizCore.normalizeSettings({}))).toBe(false);
    expect(QuizCore.hasSettingsData(QuizCore.normalizeSettings({ shortcutHelpDismissed: true }))).toBe(true);
    const helpLocal = QuizCore.normalizeSettings({ shortcutHelpDismissed: true, shortcutHelpAt: 300 });
    const helpCloudOlder = QuizCore.normalizeSettings({ shortcutHelpDismissed: false, shortcutHelpAt: 200 });
    const helpCloudNewer = QuizCore.normalizeSettings({ shortcutHelpDismissed: false, shortcutHelpAt: 500 });
    expect(QuizCore.mergeSettings(helpLocal, helpCloudOlder).shortcutHelpDismissed).toBe(true);
    expect(QuizCore.mergeSettings(helpLocal, helpCloudOlder).shortcutHelpAt).toBe(300);
    expect(QuizCore.mergeSettings(helpLocal, helpCloudNewer).shortcutHelpDismissed).toBe(false);
    expect(QuizCore.mergeSettings(helpLocal, helpCloudNewer).shortcutHelpAt).toBe(500);
    expect(QuizCore.mergeSettings(
      QuizCore.normalizeSettings({ shortcutHelpDismissed: false, shortcutHelpAt: 0 }),
      QuizCore.normalizeSettings({ shortcutHelpDismissed: true, shortcutHelpAt: 0 }),
    ).shortcutHelpDismissed).toBe(true);
  });

  it('shortAnswerCheckMode 按科目独立保存、兼容迁移旧配置且绝不进入 global-settings', () => {
    // 旧配置平滑兼容：无 shortAnswerCheckMode 时按 answerMode 迁移，'lenient' -> 'loose'
    expect(QuizCore.normalizeState({ opts: { answerMode: 'strict' } }).opts.shortAnswerCheckMode).toBe('strict');
    expect(QuizCore.normalizeState({ opts: { answerMode: 'lenient' } }).opts.shortAnswerCheckMode).toBe('loose');
    expect(QuizCore.normalizeState({ opts: { shortAnswerCheckMode: 'lenient' } }).opts.shortAnswerCheckMode).toBe('loose');
    expect(QuizCore.normalizeState({ opts: { shortAnswerCheckMode: 'off' } }).opts.shortAnswerCheckMode).toBe('off');

    // 显式修改 shortAnswerCheckModeAt 计入该科目 hasData
    const onlyMode = QuizCore.normalizeState({ opts: { shortAnswerCheckMode: 'off', shortAnswerCheckModeAt: 100 } });
    expect(QuizCore.hasData(onlyMode)).toBe(true);
    expect(QuizCore.hasData(QuizCore.normalizeState({ opts: { shortAnswerCheckMode: 'loose', shortAnswerCheckModeAt: 0 } }))).toBe(false);

    // global-settings 规范化与合并均严格剔除 shortAnswerCheckMode / shortAnswerCheckModeAt
    const s1 = QuizCore.normalizeSettings({
      opts: { shuffleOptions: false, shortAnswerCheckMode: 'off', shortAnswerCheckModeAt: 999, optsAt: 100 },
    });
    const s2 = QuizCore.normalizeSettings({
      opts: { shuffleOptions: true, shortAnswerCheckMode: 'strict', shortAnswerCheckModeAt: 1000, optsAt: 200 },
    });
    expect(Object.prototype.hasOwnProperty.call(s1.opts, 'shortAnswerCheckMode')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(s1.opts, 'shortAnswerCheckModeAt')).toBe(false);
    const ms = QuizCore.mergeSettings(s1, s2);
    expect(Object.prototype.hasOwnProperty.call(ms.opts, 'shortAnswerCheckMode')).toBe(false);
    expect(Object.prototype.hasOwnProperty.call(ms.opts, 'shortAnswerCheckModeAt')).toBe(false);

    // 单科记录合并：shortAnswerCheckMode 按 shortAnswerCheckModeAt 独立取较新值，不被全局 optsAt 覆盖
    const localSub = QuizCore.normalizeState({
      opts: { shuffleOptions: true, optsAt: 100, shortAnswerCheckMode: 'off', shortAnswerCheckModeAt: 500 },
    });
    const cloudSub = QuizCore.normalizeState({
      opts: { shuffleOptions: false, optsAt: 999, shortAnswerCheckMode: 'strict', shortAnswerCheckModeAt: 200 },
    });
    const mergedSub = QuizCore.mergeStates(localSub, cloudSub);
    expect(mergedSub.opts.shuffleOptions).toBe(false);
    expect(mergedSub.opts.shortAnswerCheckMode).toBe('off');
    expect(mergedSub.opts.shortAnswerCheckModeAt).toBe(500);

    // global-settings.shortAnswerCheckBySubject 持久化、脏值过滤与时间戳合并
    const gsA = QuizCore.normalizeSettings({
      shortAnswerCheckBySubject: { english: 'strict', 'medical-basics': 'off', '__proto__': 'off', bad: 'invalid' },
      shortAnswerCheckBySubjectAt: 300,
    });
    const gsB = QuizCore.normalizeSettings({
      shortAnswerCheckBySubject: { english: 'loose', mysql: 'off' },
      shortAnswerCheckBySubjectAt: 500,
    });
    expect(gsA.shortAnswerCheckBySubject).toEqual({ english: 'strict', 'medical-basics': 'off' });
    expect(QuizCore.hasSettingsData(gsA)).toBe(true);
    const gsMerged = QuizCore.mergeSettings(gsA, gsB);
    expect(gsMerged.shortAnswerCheckBySubject).toEqual({ english: 'loose', 'medical-basics': 'off', mysql: 'off' });
    expect(gsMerged.shortAnswerCheckBySubjectAt).toBe(500);

    // chapters 多选与旧单值 chapter 平滑兼容
    expect(QuizCore.normalizeState({ chapter: 'c02' }).chapters).toEqual(['c02']);
    expect(QuizCore.normalizeState({ chapter: 'c02' }).chapter).toBe('c02');
    const multiCh = QuizCore.normalizeState({ chapters: ['c01', 'c02', 'c01', 'bad key!'] });
    expect(multiCh.chapters).toEqual(['c01', 'c02']);
    expect(multiCh.chapter).toBe('');

    // 默认回退策略：未配置英语科目（key=english 或名称含「英语」）默认 strict，其余科目默认 off；显式配置最高优先
    expect(QuizCore.defaultShortAnswerCheckModeForSubject('english', '英语')).toBe('strict');
    expect(QuizCore.defaultShortAnswerCheckModeForSubject('cet4', '大学英语')).toBe('strict');
    expect(QuizCore.defaultShortAnswerCheckModeForSubject('medical-basics', '医学基础')).toBe('off');
    expect(QuizCore.defaultShortAnswerCheckModeForSubject('future-new', '未来新增科目')).toBe('off');

    expect(QuizCore.resolveShortAnswerCheckMode('english', '英语', {}, null)).toBe('strict');
    expect(QuizCore.resolveShortAnswerCheckMode('cet4', '大学英语', {}, null)).toBe('strict');
    expect(QuizCore.resolveShortAnswerCheckMode('medical-basics', '医学基础', {}, null)).toBe('off');
    expect(QuizCore.resolveShortAnswerCheckMode('future-new', '未来新增科目', {}, null)).toBe('off');
    // 显式保存的配置始终覆盖默认值
    expect(QuizCore.resolveShortAnswerCheckMode('english', '英语', { english: 'off' }, null)).toBe('off');
    expect(QuizCore.resolveShortAnswerCheckMode('medical-basics', '医学基础', { 'medical-basics': 'loose' }, null)).toBe('loose');
    expect(QuizCore.resolveShortAnswerCheckMode('mysql', 'MySQL数据库', { mysql: 'strict' }, { shortAnswerCheckMode: 'off', shortAnswerCheckModeAt: 10 })).toBe('strict');
  });
});
