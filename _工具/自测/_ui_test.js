// 无浏览器环境下的 UI 逻辑回归测试：把刷题 HTML 里的 <script> 抠出来，用假 DOM 跑一遍。
// 覆盖：题型多选过滤、错题/高频集合、错题次数与错误率排序、背题只看不判、模考按集合抽题。
// 用法：node _ui_test.js [html路径]（默认 _模板\刷题模板案例.html）
const fs = require('fs');
const path = require('path');
const htmlPath = process.argv[2] || path.resolve(__dirname, '..', '..', '_模板', '刷题模板案例.html');
const html = fs.readFileSync(htmlPath, 'utf8');
const src = html.match(/<script>([\s\S]*?)<\/script>/)[1];

const mkEl = (o) => {
  const e = Object.assign({
    textContent: '', value: '', dataset: {}, style: {}, hidden: false, checked: false,
    querySelectorAll: () => [], selectedOptions: [], focus: () => {}, select: () => {},
    scrollIntoView: () => {}, onclick: null, onchange: null, oninput: null,
    attributes: {},
    setAttribute(k, v) { this.attributes[k] = String(v); },
    getAttribute(k) { return k in this.attributes ? this.attributes[k] : null; },
  }, o);
  // classList 供设置抽屉开关状态、body 滚动锁定等逻辑使用。
  const classes = new Set(String(e.className || '').split(/\s+/).filter(Boolean));
  Object.defineProperty(e, 'className', {
    get: () => Array.from(classes).join(' '),
    set: (v) => { classes.clear(); String(v || '').split(/\s+/).filter(Boolean).forEach((c) => classes.add(c)); },
    enumerable: true, configurable: true,
  });
  e.classList = {
    add: (...cs) => cs.forEach((c) => classes.add(c)),
    remove: (...cs) => cs.forEach((c) => classes.delete(c)),
    contains: (c) => classes.has(c),
    toggle: (c, force) => {
      const on = force === undefined ? !classes.has(c) : !!force;
      if (on) classes.add(c); else classes.delete(c);
      return on;
    },
  };
  let _h = '';
  Object.defineProperty(e, 'innerHTML', {
    get: () => _h,
    set: (v) => { _h = String(v); },
    enumerable: true,
  });
  e.insertAdjacentHTML = (pos, s) => { _h += String(s); };
  return e;
};

// 用独立假 DOM 启动一份页面脚本；传入同一个 store 可模拟刷新后复用 localStorage。
// opts 可替换脚本源码（测静态模式）并注入 fetch/location/window.matchMedia 等。
function createEnv(sharedStore, opts) {
  opts = opts || {};
  const store = sharedStore || {};  const localStorage = {
    getItem: (k) => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); },
  };
  const handlers = {};
  const els = {
    '#subjectWrap': mkEl({ hidden: true }), '#subject': mkEl({ value: '' }),
    '#kw': mkEl({ value: '' }), '#kwClear': mkEl({ hidden: true }),
    '#saveState': mkEl({}), '#types': mkEl({}), '#collection': mkEl({ value: 'all' }),
    '#mode': mkEl({ value: 'quiz' }), '#order': mkEl({ value: 'seq' }),
    '#sortWrap': mkEl({ hidden: true }), '#sort': mkEl({ value: 'wrong' }),
    '#shuffle': mkEl({}), '#wrongBar': mkEl({ hidden: true }), '#hint': mkEl({}),
    '#prog': mkEl({ style: { width: '' } }), '#context': mkEl({}), '#box': mkEl({}),
    '#stat': mkEl({}),
    '#modeModal': mkEl({ hidden: true }), '#modeModalText': mkEl({}),
    '#modeTipNo': mkEl({ checked: false }), '#modeCancel': mkEl({}), '#modeConfirm': mkEl({}),
    '#shortcutBtn': mkEl({}), '#helpModal': mkEl({ hidden: true }), '#helpClose': mkEl({}),
    '#recordBtn': mkEl({}), '#recordModal': mkEl({ hidden: true }), '#recordText': mkEl({ value: '' }),
    '#recordMsg': mkEl({}), '#recordClose': mkEl({}), '#recordExport': mkEl({}), '#recordCopy': mkEl({}),
    '#recordDownload': mkEl({}), '#recordImport': mkEl({}), '#recordSnaps': mkEl({}),
    // 本轮新增：重新刷题确认弹窗。
    '#resetModal': mkEl({ hidden: true }), '#resetHard': mkEl({ checked: false }),
    '#resetBackup': mkEl({ checked: true }), '#resetCancel': mkEl({}), '#resetConfirm': mkEl({}),
    '#resetProgressBtn': mkEl({}),
    '#uiBtn': mkEl({}), '#uiModal': mkEl({ hidden: true }), '#uiClose': mkEl({}),
    '#uiCompact': mkEl({ checked: false }), '#uiModules': mkEl({}),
    '#pcSettingsBtn': mkEl({}), '#pcSettingsMenu': mkEl({ hidden: true }),
    '#pcUiEntry': mkEl({}), '#pcCloudEntry': mkEl({ hidden: true }),
    '#pcCloudUnavailable': mkEl({}), '#cloudFold': mkEl({ hidden: true, open: false }),
    '#cloudToast': mkEl({ hidden: true }),
    '#filterFold': mkEl({ open: true }), '#foldSummary': mkEl({}),
    // R2 刷题设置折叠区：假 DOM 需要存在 #cfgDropWrong / #practiceFold 才能绑定与断言。
    '#practiceFold': mkEl({ open: false }), '#cfgDropWrong': mkEl({ checked: true }),
    '#cfgAnswerMode': mkEl({ value: 'lenient' }),
    '#settingsPanel': mkEl({}), '#panelToggle': mkEl({}), '#panelMask': mkEl({ hidden: true }),
    '#panelClose': mkEl({}),
  };
  // 假 DOM 不解析 innerHTML：给 #box 补最小 querySelector，只服务填空题的草稿输入框，
  // 从渲染出的 HTML 读取 data-note / readonly / placeholder，并统计 focus() / blur() 调用，
  // 用于断言「换到填空题自动聚焦」「判定后输入框只读」。
  const noteStub = mkEl({tagName: 'TEXTAREA', dataset: {}, value: ''});
  const noteCalls = {focus: 0, blur: 0};
  noteStub.focus = () => { noteCalls.focus++; noteStub.__focused = true; };
  noteStub.blur = () => { noteCalls.blur++; noteStub.__focused = false; };
  els['#box'].querySelector = (sel) => {
    if (!/^textarea\[data-note\]/.test(String(sel))) return null;
    const boxHtml = els['#box'].innerHTML || '';
    const at = boxHtml.indexOf('<textarea');
    if (at < 0) return null;
    const tag = /<textarea[^>]*>/.exec(boxHtml.slice(at));
    const id = /data-note="(\d+)"/.exec(tag ? tag[0] : '');
    if (!id) return null;
    noteStub.dataset.note = id[1];
    noteStub.readonly = /\breadonly\b/.test(tag[0]);
    const ph = /placeholder="([^"]*)"/.exec(tag[0]);
    noteStub.placeholder = ph ? ph[1] : '';
    return noteStub;
  };
  const document = {
    body: mkEl({}),
    activeElement: null,
    addEventListener: (t, f) => { (handlers[t] = handlers[t] || []).push(f); },
    querySelector: (s) => (s in els ? els[s] : null),
    createElement: () => mkEl({ click() {}, setAttribute() {} }),
  };
  const win = opts.window || {};
  const navigator = {};
  new Function('document', 'localStorage', 'window', 'navigator', 'confirm', 'Blob', 'URL', 'setTimeout', 'fetch', 'location',
    (opts.source || src) + '\n;'
  )(document, localStorage, win, navigator, opts.confirm || (() => true), function () {},
    { createObjectURL: () => 'blob:x' }, setTimeout, opts.fetch, opts.location);
  const fire = (type, ev) => (handlers[type] || []).forEach((f) => f(Object.assign({
    target: { tagName: 'BODY', closest: () => null }, preventDefault() {}, ctrlKey: false, metaKey: false, altKey: false,
  }, ev)));
  return { api: win.__api, els, fire, store, window: win, document, noteStub, noteCalls };
}

const env = createEnv();
const { api, els, fire, window: win } = env;
const getSt = () => api.st();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (cond, msg) => { console.log((cond ? '  ✔ ' : '  ✘ FAIL ') + msg); if (!cond) fails++; };
const reset = () => {
  if (!els['#modeModal'].hidden) api.modeModalAction('cancel');
  api.setKw('');
  win.__v = null;
  api.setState({ mode: 'quiz', kw: '', types: [], collection: 'all', order: 'seq', wrongSort: 'wrong' });
  api.syncControls();
  render();
};
const render = () => api.render();
const poolIds = () => api.pool().map((q) => q.id);
const correctDisp = (q) => api.canonicalToDisplay(q, q.answerLetters);
const wrongDisp = (q) => api.displayOptions(q).map((o) => o.key).find((k) => !correctDisp(q).includes(k));

(async () => {
  console.log(`题库 ${api.BANK.length} 题（测试页面：${path.basename(htmlPath)}）`);

  console.log('\n[1] 旧版错题存档迁移 + 题型多选 / 题目集合过滤');
  const old = api.normalizeState({ wrong: { 1: { n: 2, pick: 'B', at: 123 } } });
  ok(old.attempts['1'].total === 2 && old.attempts['1'].wrong === 2, '旧 wrong.n=2 迁移为总次数 2 / 错误 2');
  ok(!!old.wrong['1'], '旧错题仍保留在错题集合');
  const fresh = api.normalizeState({});
  ok(fresh.mode === 'mem' && fresh.kw === '' && fresh.modeTipDismissed === false, '新存档默认背题模式/空搜索/未屏蔽切换提示');
  api.setState({ types: ['single'] }); api.syncControls();
  ok(api.basePool().length > 0 && api.basePool().every((q) => q.type === 'single'), '只勾单选 → 只剩单选题');
  api.setState({ types: ['judge', 'short'] }); api.syncControls();
  ok(api.basePool().every((q) => q.type === 'judge' || !['single', 'multi', 'judge'].includes(q.type)), '勾判断+简答 → 只剩这两类');
  api.setState({ types: [] }); api.syncControls();
  ok(api.basePool().length === api.BANK.length, '一个题型都不选 → 默认全部题目');
  reset();
  const hotQ = api.BANK.find((q) => q.count > 1);
  api.setState({ collection: 'hot' }); api.syncControls();
  ok(poolIds().length > 0 && poolIds().every((id) => api.BANK.find((q) => q.id === id).count > 1), `高频集合只含出现 ≥2 次的题（${poolIds().length} 题）`);

  console.log('\n[2] 题干搜索（居中搜索框）');
  reset();
  const kw = api.BANK[0].stem.slice(0, 4);
  api.setKw(kw); api.render();
  ok(api.basePool().length > 0 && api.basePool().every((q) => q.stem.includes(kw)), `搜索「${kw}」只按题干过滤`);
  api.setKw('不存在的关键词zzz');
  ok(api.basePool().length === 0, '无匹配时返回空列表');
  api.setKw('');

  console.log('\n[3] 选项乱序与显示编号映射');
  const single = api.BANK.find((q) => q.type === 'single' && q.answerLetters && q.options.length > 1);
  const judgeQ = api.BANK.find((q) => q.type === 'judge' && q.options.length > 1);
  ok(api.optionOrder(single).join('') !== single.options.map((o) => o.key).join(''), '单选/多选选项顺序已打乱');
  ok(api.displayOptions(single).map((o) => o.key).join('') === 'ABCD'.slice(0, single.options.length), '乱序后重新编号 A/B/C…');
  ok(api.optionOrder(judgeQ).join('') === judgeQ.options.map((o) => o.key).join(''), '判断题保持正确/错误原顺序');
  ok(api.displayToCanonical(single, correctDisp(single)) === single.answerLetters, '正确显示字母能映射回原始答案键');

  console.log('\n[4] 刷题判对/判错 + 错误次数/总次数累计');
  reset();
  const correctKey = correctDisp(single);
  const wrongKey = wrongDisp(single);
  const wrongCanon = api.displayToCanonical(single, wrongKey);
  getSt().idx = api.pool().findIndex((q) => q.id === single.id);
  api.render();
  fire('keydown', { key: correctKey.toLowerCase() });
  ok(els['#box'].innerHTML.includes('✔ 正确'), '按乱序后的正确答案键 → 显示正确横幅');
  ok(getSt().attempts[single.id].total === 1 && getSt().attempts[single.id].wrong === 0, '答对 → 总次数 1，错误 0');
  const i0 = getSt().idx;
  await sleep(750);
  ok(getSt().idx === i0 + 1, '答对后自动进入下一题');
  getSt().idx = api.pool().findIndex((q) => q.id === single.id);
  win.__v = null; api.render();
  fire('keydown', { key: wrongKey.toLowerCase() });
  ok(els['#box'].innerHTML.includes('✘ 答错了'), '按乱序后的错误答案键 → 显示答错横幅');
  ok(getSt().attempts[single.id].total === 2 && getSt().attempts[single.id].wrong === 1, '答错 → 总次数 2，错误 1');
  ok(getSt().wrong[single.id] && getSt().wrong[single.id].pick === wrongCanon, '错题记录保存原始选项键，不受乱序影响');
  ok(els['#box'].innerHTML.includes(`你选：${wrongKey}`), '答题反馈显示的是当前乱序后的字母');
  // 判题锁（与统一 /quiz/ 同口径）：同一次访问里重复作答不再累计次数，选项带 locked。
  fire('keydown', { key: correctKey.toLowerCase() });
  ok(getSt().attempts[single.id].total === 2 && getSt().attempts[single.id].wrong === 1
    && els['#box'].innerHTML.includes('opt locked')
    && els['#box'].innerHTML.includes('本题已判定，翻题后可重做'),
    '已判定的题重复按键不再判第二次：次数不涨、选项锁定并提示可翻题重做');
  // 翻到下一题再翻回来 = 新的一次访问，判题锁自动解除，可以重做。
  const backTo = api.pool().findIndex((q) => q.id === single.id);
  getSt().idx = backTo + 1; api.render();
  getSt().idx = backTo; win.__v = null; api.render();
  fire('keydown', { key: correctKey.toLowerCase() });
  ok(getSt().attempts[single.id].total === 3 && getSt().attempts[single.id].wrong === 1, '翻题后再答对 → 总次数 3，错误仍为 1');
  ok(!getSt().wrong[single.id], '答对后从错题集合移出，但历史统计保留');
  await sleep(750);

  reset();
  const multiQ = api.BANK.find((q) => q.type === 'multi' && q.answerLetters && q.answerLetters.length >= 2);
  ok(!!multiQ, '题库里有可测试的多选题');
  getSt().idx = api.pool().findIndex((q) => q.id === multiQ.id);
  api.render();
  correctDisp(multiQ).split('').forEach((k) => fire('keydown', { key: k.toLowerCase() }));
  fire('keydown', { key: 'Enter' });
  ok(getSt().attempts[multiQ.id].total === 1 && getSt().attempts[multiQ.id].wrong === 0, '多选按乱序后的显示字母选 → 仍判对');
  ok(getSt().picks[multiQ.id].join('') === multiQ.answerLetters.split('').sort().join(''), '多选内部仍保存原始答案键');
  await sleep(750);

  // Space 与 Enter 完全等价：未选答案显示答案、已选答案判定、已判定进入下一题。
  reset();
  const spSingle = api.BANK.find((q) => q.type === 'single');
  getSt().idx = api.pool().findIndex((q) => q.id === spSingle.id);
  api.render();
  fire('keydown', { key: ' ' });
  ok(getSt().revealed[spSingle.id] === 1 && els['#box'].innerHTML.includes('答案：'),
    '未选答案时按 Space 显示答案（与 Enter 相同）');
  reset();
  getSt().idx = api.pool().findIndex((q) => q.id === multiQ.id);
  api.render();
  correctDisp(multiQ).split('').forEach((k) => fire('keydown', { key: k.toLowerCase() }));
  fire('keydown', { key: ' ' });
  ok(getSt().attempts[multiQ.id].total === 1 && getSt().attempts[multiQ.id].wrong === 0,
    '已选答案时按 Space 直接判定（多选不再只是显示答案）');
  await sleep(750);
  reset();
  const spWrong = api.BANK.find((q) => q.type === 'single');
  getSt().idx = api.pool().findIndex((q) => q.id === spWrong.id);
  api.render();
  fire('keydown', { key: wrongDisp(spWrong).toLowerCase() });
  const spIdx = getSt().idx;
  fire('keydown', { key: ' ' });
  ok(getSt().idx === spIdx + 1, '已判定后按 Space 进入下一题（与 Enter 相同）');

  console.log('\n[5] 错题集合排序：错误次数 / 错误率');
  const qs = api.BANK.filter((q) => q.answerLetters).slice(0, 3).map((q) => q.id);
  api.setState({
    collection: 'wrong', wrongSort: 'wrong',
    attempts: {
      [qs[0]]: { total: 4, wrong: 1, lastWrongAt: 100, lastPick: 'A' },
      [qs[1]]: { total: 2, wrong: 2, lastWrongAt: 300, lastPick: 'A' },
      [qs[2]]: { total: 5, wrong: 3, lastWrongAt: 200, lastPick: 'A' },
    },
    wrong: { [qs[0]]: { pick: 'A', at: 100 }, [qs[1]]: { pick: 'A', at: 300 }, [qs[2]]: { pick: 'A', at: 200 } },
  });
  api.syncControls(); els['#order'].value = 'seq';
  ok(poolIds().join(',') === [qs[2], qs[1], qs[0]].join(','), `按错误次数↓：${poolIds().join(',')}`);
  api.setState(Object.assign({}, getSt(), { wrongSort: 'rate' }));
  api.syncControls(); els['#order'].value = 'seq';
  ok(poolIds().join(',') === [qs[1], qs[2], qs[0]].join(','), `按错误率↓：${poolIds().join(',')}`);
  const s1 = api.wrongStat(api.BANK.find((q) => q.id === qs[1]));
  ok(s1.total === 2 && s1.wrong === 2 && Math.round(s1.rate * 100) === 100, '错误率 = 错误次数 / 总次数 = 100%');
  api.render();
  ok(els['#box'].innerHTML.includes(`错 2 / 共 2`), '题目上显示错误次数/总次数');
  const wrongBefore = Object.keys(getSt().wrong).length;
  api.wrongAction('clear');
  ok(Object.keys(getSt().wrong).length === 0 && Object.keys(getSt().attempts).length >= 3, '清空错题记录后统计仍保留');

  console.log('\n[6] 背题模式只看不判');
  reset();
  const mq = api.BANK.find((q) => q.type === 'single' && q.options.length > 1);
  getSt().idx = api.pool().findIndex((q) => q.id === mq.id);
  els['#mode'].value = 'mem'; api.render();
  ok(els['#box'].innerHTML.includes('答案：'), '背题模式直接显示答案');
  const beforeAttempts = JSON.stringify(getSt().attempts);
  fire('click', { target: { tagName: 'DIV', closest: (s) => (s === '.opt' ? { dataset: { k: mq.options[0].key } } : null) } });
  fire('keydown', { key: mq.answerLetters.charAt(0).toLowerCase() });
  ok(JSON.stringify(getSt().attempts) === beforeAttempts, '背题模式点击/按键都不计入答题统计');
  const idxBefore = getSt().idx;
  fire('keydown', { key: 'ArrowRight' });
  ok(getSt().idx === idxBefore + 1, '背题模式仍可用方向键翻题');

  console.log('\n[7] 模考只在当前集合内抽题');
  reset();
  api.setState({ types: ['judge'], collection: 'all' }); api.syncControls(); els['#mode'].value = 'exam';
  api.render();
  const exam = getSt().exam;
  const examQs = (exam ? exam.ids : []).map((id) => api.BANK.find((q) => q.id === id));
  const judgeCount = api.BANK.filter((q) => q.type === 'judge').length;
  ok(exam && exam.ids.length === Math.min(10, judgeCount), `多选勾判断 → 模考只抽判断，实际 ${examQs.length} 题`);
  ok(examQs.every((q) => q.type === 'judge'), '模考题全部来自当前题型筛选');
  fire('keydown', { key: 'Enter' });
  ok(getSt().exam.submit === true, '模考按 Enter 交卷（保持原行为）');
  reset();
  api.setState({ mode: 'exam', types: ['judge'], collection: 'all', idx: 0 });
  api.syncControls(); els['#mode'].value = 'exam'; api.render();
  fire('keydown', { key: ' ' });
  ok(getSt().exam.submit === true, '模考按 Space 同样交卷（与 Enter 完全一致）');
  ok(els['#context'].innerHTML.includes('全部题目') && els['#context'].innerHTML.includes('全真模考'), '模考标题提示当前集合与模式');
  reset();
  els['#mode'].value = 'quiz'; api.render();
  ok(els['#context'].innerHTML.includes('全部题目') && els['#context'].innerHTML.includes('刷题模式'), '刷题标题提示当前集合与模式');
  ok(els['#subjectWrap'].hidden === true, '只有一个科目时不显示科目下拉框');

  console.log('\n[8] 切换模式：确认框 / 取消 / 清空进度 / 不再提示');
  reset();
  api.setState({
    mode: 'quiz', types: [], collection: 'all', order: 'seq', kw: '', idx: 2,
    picks: { 1: ['B'] }, revealed: { 1: 1 }, done: { 1: 0 },
    attempts: { 1: { total: 3, wrong: 2, lastWrongAt: 100, lastPick: 'B' } },
    wrong: { 1: { pick: 'B', at: 100 } },
  });
  api.syncControls(); render();
  ok(api.hasModeProgress(), '有题号/选择/显示状态时判定为存在进度');
  const attemptsBefore = JSON.stringify(getSt().attempts);
  const wrongStatsBefore = JSON.stringify(getSt().wrong);
  els['#mode'].value = 'mem'; els['#mode'].onchange();
  ok(els['#modeModal'].hidden === false, '切换模式且存在进度 → 弹出确认框');
  ok(getSt().mode === 'quiz' && els['#mode'].value === 'quiz', '弹框时保持原模式');
  const idxBeforeSwitch = getSt().idx;
  fire('keydown', { key: 'ArrowRight' });
  ok(getSt().idx === idxBeforeSwitch, '确认框打开时屏蔽翻题快捷键');
  fire('keydown', { key: 'Escape' });
  ok(els['#modeModal'].hidden === true && getSt().mode === 'quiz' && getSt().idx === idxBeforeSwitch, '按 Esc 取消并保留进度');
  els['#mode'].value = 'mem'; els['#mode'].onchange();
  api.modeModalAction('confirm');
  const stAfter = getSt();
  ok(els['#modeModal'].hidden && stAfter.mode === 'mem' && els['#mode'].value === 'mem', '确认后切到背题模式');
  ok(stAfter.idx === 0 && els['#prog'].style.width === (100 / api.pool().length) + '%', '确认后清空题号并回到进度条起点');
  ok(Object.keys(stAfter.picks).length === 0 && Object.keys(stAfter.revealed).length === 0
    && Object.keys(stAfter.done).length === 0 && stAfter.exam === null && win.__v == null,
    '确认后清空选择/判题/答案显示/模考现场');
  ok(JSON.stringify(stAfter.attempts) === attemptsBefore && JSON.stringify(stAfter.wrong) === wrongStatsBefore,
    '切换模式保留错题记录与历史统计');

  reset();
  els['#mode'].value = 'mem'; els['#mode'].onchange();
  ok(els['#modeModal'].hidden === true && getSt().mode === 'mem' && getSt().idx === 0, '没有进度时直接切换不弹框');

  reset();
  api.setState({ mode: 'quiz', idx: 1, revealed: { 1: 1 } });
  api.syncControls(); render();
  els['#mode'].value = 'mem'; els['#mode'].onchange();
  ok(!els['#modeModal'].hidden, '重新构造进度后再切模式 → 再次弹框');
  els['#modeTipNo'].checked = true;
  api.modeModalAction('confirm');
  ok(getSt().mode === 'mem' && getSt().modeTipDismissed === true, '勾选“以后不再提示”并确认 → 记录设置');
  getSt().idx = 2; api.render();
  els['#mode'].value = 'quiz'; els['#mode'].onchange();
  ok(els['#modeModal'].hidden === true && getSt().mode === 'quiz' && getSt().idx === 0,
    '勾过“不再提示”后切换直接清空进度、不再弹框');

  console.log('\n[9] 模考结果按钮走同一套切换逻辑');
  reset();
  api.setState({ mode: 'exam', types: [], collection: 'all', idx: 0 });
  api.syncControls(); render();
  ok(!!getSt().exam, '进入模考生成现场');
  const wrongBtnTarget = { tagName: 'BUTTON', closest: (s) => (s === '[data-e]' ? { dataset: { e: 'wrong' } } : null) };
  fire('click', { target: wrongBtnTarget, preventDefault() {} });
  ok(!els['#modeModal'].hidden && getSt().mode === 'exam' && getSt().collection === 'all',
    '模考结果点“看错题”先弹确认框，取消前不改状态');
  api.modeModalAction('cancel');
  ok(getSt().mode === 'exam' && getSt().collection === 'all' && !!getSt().exam, '取消后模考现场保留');
  fire('click', { target: wrongBtnTarget, preventDefault() {} });
  api.modeModalAction('confirm');
  ok(getSt().mode === 'quiz' && getSt().collection === 'wrong'
    && els['#mode'].value === 'quiz' && els['#collection'].value === 'wrong',
    '确认后切到刷题模式并定位错题集合');
  ok(getSt().exam === null && getSt().idx === 0 && Object.keys(getSt().picks).length === 0,
    '确认后清空模考现场与题号');

  console.log('\n[10] 配置记忆：刷新后恢复模式/题型/集合/顺序/错题排序/搜索/题号');
  reset();
  const seedAttempts = {}, seedWrong = {};
  [1, 2, 5, 8].forEach((id, i) => {
    seedAttempts[id] = { total: 2 + i, wrong: 1, lastWrongAt: 100 + i, lastPick: 'A' };
    seedWrong[id] = { pick: 'A', at: 100 + i };
  });
  api.setState({
    mode: 'quiz', types: ['single', 'judge'], collection: 'all', order: 'seq',
    wrongSort: 'wrong', kw: '', idx: 0, attempts: seedAttempts, wrong: seedWrong,
    modeTipDismissed: true,
  });
  api.syncControls(); api.setKw(''); render();
  els['#collection'].value = 'wrong'; els['#collection'].onchange();
  els['#order'].value = 'rand'; els['#order'].onchange();
  els['#sort'].value = 'rate'; els['#sort'].onchange();
  els['#kw'].value = 'Python'; els['#kw'].oninput();
  ok(api.pool().length >= 2, `筛选后的题池有 ${api.pool().length} 题，可测试题号记忆`);
  api.next();
  const saved = getSt();
  ok(saved.mode === 'quiz' && saved.collection === 'wrong' && saved.order === 'rand'
    && saved.wrongSort === 'rate' && saved.kw === 'Python'
    && saved.types.slice().sort().join(',') === 'judge,single' && saved.idx === 1,
    '配置与当前题号已写入状态');
  const savedIdx = saved.idx, savedPoolLen = api.pool().length;
  const savedQid = api.pool()[savedIdx].id;
  const env2 = createEnv(env.store);
  ok(env2.api.st().mode === 'quiz' && env2.els['#mode'].value === 'quiz', '刷新后恢复上次模式');
  ok(env2.api.st().types.slice().sort().join(',') === 'judge,single'
    && env2.els['#types'].innerHTML.includes('value="single" checked')
    && env2.els['#types'].innerHTML.includes('value="judge" checked'), '刷新后恢复题型多选');
  ok(env2.els['#collection'].value === 'wrong' && env2.els['#order'].value === 'rand'
    && env2.els['#sort'].value === 'rate' && env2.els['#sortWrap'].hidden === false,
    '刷新后恢复题目集合、顺序、错题排序');
  ok(env2.els['#kw'].value === 'Python' && env2.els['#kwClear'].hidden === false
    && env2.api.basePool().every((q) => q.stem.toLowerCase().includes('python')),
    '刷新后恢复搜索关键词并应用筛选');
  // 本轮 #4a：刷新后按 lastId 恢复题目；随机顺序重新洗牌，题号可能变化，但展示的仍是上次那道题。
  const restoredIdx = env2.api.st().idx;
  ok(env2.api.pool().length === savedPoolLen && restoredIdx >= 0
    && env2.api.pool().findIndex((q) => q.id === savedQid) === restoredIdx
    && env2.api.pool()[restoredIdx].id === savedQid, '刷新后按 lastId 回到上次题目（题池长度一致）');
  ok(env2.api.st().modeTipDismissed === true, '刷新后仍记住“不再提示”');
  env2.els['#mode'].value = 'mem'; env2.els['#mode'].onchange();
  ok(env2.els['#modeModal'].hidden === true && env2.api.st().mode === 'mem' && env2.api.st().idx === 0,
    '刷新后不再提示并直接切换模式');

  console.log('\n[11] 剩余题：没答对过且不在错题集 + 答完当次保留可回看');
  reset();
  const remWrongQ = api.BANK[0], remUnseenQ = api.BANK[api.BANK.length - 1], remMasteredQ = api.BANK[2];
  api.setState({
    mode: 'quiz', collection: 'remain', types: [], kw: '', order: 'seq', wrongSort: 'wrong', idx: 0,
    right: { [remMasteredQ.id]: 1 },
    wrong: { [remWrongQ.id]: { pick: 'A', at: 100 } },
    attempts: {
      [remWrongQ.id]: { total: 1, wrong: 1, lastWrongAt: 100, lastPick: 'A' },
      [remMasteredQ.id]: { total: 1, wrong: 0, lastWrongAt: 0, lastPick: '' },
    },
  });
  api.syncControls(); render();
  const remPool = api.basePool();
  ok(remPool.length === api.BANK.length - 2 && remPool.every((q) => !getSt().right[q.id] && !getSt().wrong[q.id]),
    'R1 剩余题 = 没答对过且不在错题集（已掌握与错题都排除）');
  ok(!remPool.some((q) => q.id === remWrongQ.id) && remPool.some((q) => q.id === remUnseenQ.id),
    '答错的题移出剩余题，从未作答的题仍在');
  ok(!remPool.some((q) => q.id === remMasteredQ.id), '已标记已掌握的题不在剩余题中');
  ok(api.normalizeState({ collection: 'remain' }).collection === 'remain'
    && api.normalizeState({ collection: 'wrongRemain' }).collection === 'wrongRemain',
    '新集合值纳入存档校验，可正常持久化');
  api.setState(Object.assign({}, getSt(), { types: ['single'] })); api.syncControls();
  ok(api.basePool().length > 0 && api.basePool().every((q) => q.type === 'single' && !getSt().right[q.id]),
    '剩余题同时受题型多选过滤');
  const remFirst = api.basePool()[0];
  const remKw = remFirst.stem.slice(0, 4);
  api.setKw(remKw);
  ok(api.basePool().length > 0 && api.basePool().every((q) => q.stem.includes(remKw) && !getSt().right[q.id]),
    '剩余题同时受题干搜索过滤');
  api.setKw('');
  api.setState(Object.assign({}, getSt(), { types: [] })); api.syncControls(); render();
  const remAnswerQ = api.BANK.find((q) => q.type === 'single' && !getSt().right[q.id]);
  const remBeforeIds = poolIds();
  const remPos = remBeforeIds.indexOf(remAnswerQ.id);
  const remNextExpected = remBeforeIds[remPos + 1] || remBeforeIds[remPos - 1];
  getSt().idx = remPos; api.render();
  fire('keydown', { key: correctDisp(remAnswerQ).toLowerCase() });
  ok(els['#box'].innerHTML.includes('✔ 正确'), '剩余题答对后先显示正确反馈');
  ok(api.pool().some((q) => q.id === remAnswerQ.id) && !!getSt().right[remAnswerQ.id],
    '反馈期间当前题临时保留且已标记掌握');
  await sleep(750);
  const remAfterIds = poolIds();
  ok(remAfterIds.includes(remAnswerQ.id) && api.sessionKeptIds().includes(remAnswerQ.id),
    'R3 自动进入下一题后答对的剩余题仍留在列表可回看（会话保留）');
  const remNow = api.pool()[getSt().idx];
  ok(!!remNow && remNow.id === remNextExpected, '答对剩余题后紧接下一道剩余题，不跳题');
  const remReload = createEnv(env.store);
  ok(remReload.els['#collection'].value === 'remain' && remReload.api.st().collection === 'remain',
    '刷新后恢复剩余题集合');
  ok(!remReload.api.basePool().some((q) => q.id === remAnswerQ.id) && remReload.api.sessionKeptIds().length === 0,
    '刷新（新会话）后已答对的剩余题不再出现，会话保留集清空');

  console.log('\n[12] 剩余错题：错题中的未掌握题 + 错题排序与工具栏');
  reset();
  const wrA = api.BANK[0].id, wrB = api.BANK[1].id, wrC = api.BANK[4].id, wrMastered = api.BANK[2].id;
  api.setState({
    mode: 'quiz', collection: 'wrongRemain', types: [], kw: '', order: 'seq', wrongSort: 'id', idx: 0,
    wrong: {
      [wrA]: { pick: 'A', at: 100 }, [wrB]: { pick: 'B', at: 200 },
      [wrC]: { pick: 'C', at: 300 }, [wrMastered]: { pick: 'D', at: 400 },
    },
    right: { [wrMastered]: 1 },
    attempts: {
      [wrA]: { total: 2, wrong: 1, lastWrongAt: 100, lastPick: 'A' },
      [wrB]: { total: 4, wrong: 3, lastWrongAt: 200, lastPick: 'B' },
      [wrC]: { total: 1, wrong: 1, lastWrongAt: 300, lastPick: 'C' },
    },
  });
  api.syncControls(); render();
  ok(poolIds().join(',') === [wrA, wrB, wrC].join(','), '剩余错题只含错题中还没掌握的题');
  ok(!poolIds().includes(wrMastered), '已掌握的错题不进入剩余错题');
  ok(els['#sortWrap'].hidden === false && els['#wrongBar'].hidden === false, '剩余错题显示错题排序和工具栏');
  ok(els['#context'].innerHTML.includes('剩余错题') && els['#context'].innerHTML.includes('按题号顺序'),
    '标题显示剩余错题与当前排序');
  els['#sort'].value = 'rate'; els['#sort'].onchange();
  ok(poolIds().join(',') === [wrC, wrB, wrA].join(','), '剩余错题按错误率排序生效');
  api.setState(Object.assign({}, getSt(), { types: ['single'] })); api.syncControls();
  ok(poolIds().join(',') === String(wrC), '剩余错题同时受题型过滤');
  api.setState(Object.assign({}, getSt(), { types: [] })); api.syncControls(); render();
  const wrFirst = api.pool()[0];
  api.markMastered(wrFirst);
  ok(!getSt().wrong[wrFirst.id] && !!getSt().right[wrFirst.id], '剩余错题标记已掌握 → 移出错题集');
  ok(!poolIds().includes(wrFirst.id) && poolIds().length === 2, '剩余错题列表随即缩短');
  ok(!!getSt().attempts[wrFirst.id], '移出剩余错题后历史答题统计保留');
  const wrReload = createEnv(env.store);
  ok(wrReload.els['#collection'].value === 'wrongRemain' && wrReload.api.st().collection === 'wrongRemain'
    && wrReload.els['#sortWrap'].hidden === false, '刷新后恢复剩余错题集合与排序控件');

  console.log('\n[13] 快捷键说明大全：打开 / 关闭 / 屏蔽背后快捷键');
  reset();
  api.setState({ mode: 'quiz', types: [], collection: 'all', order: 'seq', kw: '', idx: 1 });
  api.syncControls(); render();
  const helpSnap = JSON.stringify(getSt());
  ok(html.includes('<dt><kbd>Space</kbd> / <kbd>Enter</kbd></dt><dd>提交已选答案（多选用它判定）；已判题时进入下一题；未选答案时显示答案</dd>'),
    '快捷键大全：Space 与 Enter 合并为同一行语义');
  fire('keydown', { key: '?' });
  ok(els['#helpModal'].hidden === false, '按 ? 打开快捷键大全');
  fire('keydown', { key: 'ArrowRight' });
  fire('keydown', { key: 'a' });
  ok(JSON.stringify(getSt()) === helpSnap, '快捷键大全打开时答题/翻题快捷键暂停');
  fire('keydown', { key: 'Escape' });
  ok(els['#helpModal'].hidden === true, '按 Esc 关闭快捷键大全');
  fire('keydown', { key: '?' });
  ok(!els['#helpModal'].hidden && JSON.stringify(getSt()) === helpSnap, '再次打开并保持当前进度不变');
  const helpCloseTarget = { tagName: 'BUTTON', closest: (s) => (s === '[data-h]' ? { dataset: { h: 'close' } } : null) };
  fire('click', { target: helpCloseTarget, preventDefault() {} });
  ok(els['#helpModal'].hidden === true, '点击关闭按钮关闭快捷键大全');
  const helpOpenTarget = { tagName: 'BUTTON', closest: (s) => (s === '[data-h]' ? { dataset: { h: 'open' } } : null) };
  fire('click', { target: helpOpenTarget, preventDefault() {} });
  ok(els['#helpModal'].hidden === false, '点击“快捷键大全”按钮打开');
  fire('keydown', { key: '?' });
  ok(els['#helpModal'].hidden === true, '再按 ? 关闭快捷键大全');
  fire('keydown', { key: '?', target: { tagName: 'INPUT', closest: () => null } });
  ok(els['#helpModal'].hidden === true, '搜索框等输入框里按 ? 不弹出大全');
  api.setState({ mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 1, revealed: { 1: 1 } });
  api.syncControls(); win.__v = null; render();
  els['#mode'].value = 'mem'; els['#mode'].onchange();
  ok(!els['#modeModal'].hidden, '模式切换确认框打开');
  fire('keydown', { key: '?' });
  ok(els['#helpModal'].hidden === true, '模式确认框打开时按 ? 不叠加弹出快捷键大全');
  api.modeModalAction('cancel');
  ok(els['#modeModal'].hidden && els['#helpModal'].hidden, '取消模式确认框后两个弹窗都关闭');

  console.log('\n[14] 手机触控：多选提交按钮 / 简答自评按钮');
  reset();
  const mq2 = api.BANK.find((q) => q.type === 'multi');
  ok(!!mq2, '题库里有可测试的多选题');
  getSt().idx = api.pool().findIndex((q) => q.id === mq2.id); api.render();
  ok(!els['#box'].innerHTML.includes('data-a="submit"'), '多选未勾选时不显示提交按钮');
  api.chooseKey(mq2, api.displayOptions(mq2)[0].key); api.render();
  ok(els['#box'].innerHTML.includes('data-a="submit"') && els['#box'].innerHTML.includes('提交判定'),
    '多选勾选后显示触控“提交判定”按钮');
  getSt().picks[mq2.id] = [];
  correctDisp(mq2).split('').forEach((k) => api.chooseKey(mq2, k));
  const submitTarget = { tagName: 'BUTTON', closest: (s) => (s === '[data-a]' ? { dataset: { a: 'submit' } } : null) };
  fire('click', { target: submitTarget, preventDefault() {} });
  ok(getSt().attempts[mq2.id].total === 1 && getSt().attempts[mq2.id].wrong === 0
    && els['#box'].innerHTML.includes('✔ 正确'), '点“提交判定”完成多选判题并显示反馈');
  await sleep(750);
  reset();
  const shortQ = api.BANK.find((q) => !['single', 'multi', 'judge'].includes(q.type));
  ok(!!shortQ, '题库里有可测试的简答题');
  getSt().idx = api.pool().findIndex((q) => q.id === shortQ.id); api.render();
  const revealTarget = { tagName: 'BUTTON', closest: (s) => (s === '[data-a]' ? { dataset: { a: 'reveal' } } : null) };
  fire('click', { target: revealTarget, preventDefault() {} });
  ok(els['#box'].innerHTML.includes('data-a="self-ok"') && els['#box'].innerHTML.includes('data-a="self-no"'),
    '简答显示答案后提供触控“我答对了 / 我答错了”按钮');
  const selfOkTarget = { tagName: 'BUTTON', closest: (s) => (s === '[data-a]' ? { dataset: { a: 'self-ok' } } : null) };
  fire('click', { target: selfOkTarget, preventDefault() {} });
  ok(getSt().attempts[shortQ.id].total === 1 && getSt().attempts[shortQ.id].wrong === 0 && !!getSt().right[shortQ.id],
    '点“我答对了”记录答对并标记已掌握');

  console.log('\n[15] 学习记录导出 / 导入备份');
  reset();
  const bkId = api.BANK[0].id, bkRight = api.BANK[1].id;
  api.setState({
    mode: 'quiz', collection: 'all', types: ['single'], kw: '', order: 'seq', wrongSort: 'rate', idx: 2,
    attempts: { [bkId]: { total: 3, wrong: 2, lastWrongAt: 123, lastPick: 'B' } },
    wrong: { [bkId]: { pick: 'B', at: 123 } },
    right: { [bkRight]: 1 }, done: { [bkRight]: 1 }, revealed: { [bkRight]: 1 },
    picks: { [bkRight]: ['A'] }, modeTipDismissed: true,
  });
  api.syncControls(); render();
  const backupText = api.buildRecordText();
  const parsedBackup = JSON.parse(backupText);
  ok(parsedBackup.app === 'xxtquiz-record' && typeof parsedBackup.subject === 'string'
    && parsedBackup.state.wrong[bkId] && parsedBackup.state.right[bkRight] === 1
    && parsedBackup.state.attempts[bkId].total === 3, '导出备份包含应用/科目与完整学习记录');
  const recOpenTarget = { tagName: 'BUTTON', closest: (s) => (s === '[data-rec]' ? { dataset: { rec: 'open' } } : null) };
  fire('click', { target: recOpenTarget, preventDefault() {} });
  const openedBackup = JSON.parse(els['#recordText'].value);
  ok(els['#recordModal'].hidden === false && openedBackup.app === 'xxtquiz-record'
    && openedBackup.state.attempts[bkId].total === 3 && openedBackup.state.wrongSort === 'rate',
    '点“记录备份”打开弹窗并预填当前记录');
  api.setState({ mode: 'mem', collection: 'all', types: [], kw: '', idx: 0 });
  api.syncControls(); render();
  ok(Object.keys(getSt().attempts).length === 0 && getSt().mode === 'mem', '清空后模拟另一台设备/误操作状态');
  els['#recordText'].value = backupText;
  const importTarget = { tagName: 'BUTTON', closest: (s) => (s === '[data-r]' ? { dataset: { r: 'import' } } : null) };
  fire('click', { target: importTarget, preventDefault() {} });
  const restored = getSt();
  ok(els['#recordModal'].hidden === true && restored.mode === 'quiz' && restored.collection === 'all'
    && restored.types.join(',') === 'single' && restored.wrongSort === 'rate' && restored.idx === 2
    && restored.attempts[bkId].total === 3 && !!restored.wrong[bkId]
    && restored.right[bkRight] === 1 && restored.modeTipDismissed === true,
    '导入备份恢复学习记录、配置与当前题号');
  ok(els['#collection'].value === 'all' && els['#mode'].value === 'quiz'
    && els['#types'].innerHTML.includes('value="single" checked'), '导入后筛选控件与题型勾选同步恢复');
  const beforeBad = JSON.stringify(getSt());
  api.openRecordModal();
  els['#recordText'].value = '{not json';
  api.recordAction('import');
  ok(JSON.stringify(getSt()) === beforeBad && els['#recordModal'].hidden === false
    && els['#recordMsg'].textContent.includes('JSON'), '无效 JSON 导入失败且不覆盖当前记录');
  els['#recordText'].value = JSON.stringify({ app: 'xxtquiz-record', subject: '别的科目', state: JSON.parse(backupText).state });
  api.recordAction('import');
  ok(JSON.stringify(getSt()) === beforeBad && els['#recordMsg'].textContent.includes('别的科目'),
    '其他科目的备份拒绝导入');
  fire('keydown', { key: 'Escape' });
  ok(els['#recordModal'].hidden === true, '按 Esc 关闭学习记录备份弹窗');
  const rawParsed = api.parseRecordText(JSON.stringify({ wrongSort: 'id', collection: 'remain', attempts: { 1: { total: 2, wrong: 1 } } }));
  ok(!rawParsed.error && rawParsed.state.wrongSort === 'id' && rawParsed.state.collection === 'remain'
    && rawParsed.state.attempts['1'].total === 2, '也支持导入无包装的旧记录 JSON');

  console.log('\n[16] 纯静态部署模式：不请求本地服务，只写浏览器存储');
  ok(!src.includes('@@STATIC_JSON@@') && /const STATIC_MODE = false;/.test(src), '模板占位符已注入 STATIC_MODE=false');
  ok(src.includes("baseUrl: 'https://api.774822.xyz/api/cloud', credentials: 'include'"),
    '云同步适配器配置为跨源 API 并携带 Cookie');
  const staticSrc = src.replace(/const STATIC_MODE = (?:true|false);/, 'const STATIC_MODE = true;');
  ok(staticSrc !== src, '可构造 STATIC_MODE=true 的静态页面脚本');
  const fetchCalls = [];
  const staticStore = {};
  const staticOpts = {
    source: staticSrc,
    location: { protocol: 'https:' },
    fetch: (...args) => { fetchCalls.push(args); return Promise.reject(new Error('static should not fetch')); },
    window: { matchMedia: (q) => ({ matches: /max-width:\s*760px/.test(q), media: q }) },
  };
  const envS = createEnv(staticStore, staticOpts);
  // 静态部署页也会探测同源 /api/cloud/health，但绝不能请求本地服务的 /api/state。
  const stateCalls = () => fetchCalls.filter((args) => String(args[0]).includes('/api/state')).length;
  ok(envS.els['#saveState'].textContent.includes('本机浏览器') && stateCalls() === 0,
    '静态模式不请求 /api/state，并提示记录保存在本机浏览器');
  ok(envS.els['#filterFold'].open === true && !envS.els['#settingsPanel'].classList.contains('open')
    && envS.els['#panelMask'].hidden === true && envS.els['#panelToggle'].getAttribute('aria-expanded') === 'false',
    '手机窄屏初始化时设置抽屉默认关闭、遮罩隐藏且筛选区保持展开');
  envS.api.setState({
    mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 2,
    attempts: { 1: { total: 1, wrong: 1, lastWrongAt: 100, lastPick: 'A' } },
  });
  envS.api.syncControls(); envS.api.render();
  envS.els['#mode'].value = 'quiz';
  envS.api.next();
  // 本轮新增本地滚动快照：除主记录外还会写 ::snap::<slot> 与 ::snapIndex，但都只在本机 localStorage。
  const staticKeys = Object.keys(staticStore);
  const staticBase = staticKeys.find((k) => !k.includes('::snap'));
  ok(staticBase === 'xxtquiz::刷题模板案例 · 期末刷题' && staticKeys.length >= 3
    && staticKeys.every((k) => k === staticBase || k.startsWith(staticBase + '::snap::') || k === staticBase + '::snapIndex')
    && stateCalls() === 0 && envS.els['#saveState'].textContent.includes('本机浏览器'),
    '静态模式只写 localStorage（主记录 + 本地快照），保存后不发起接口请求');
  const envS2 = createEnv(staticStore, staticOpts);
  ok(envS2.api.st().idx === 3 && envS2.api.st().attempts['1'].total === 1 && stateCalls() === 0,
    '静态模式刷新后从 localStorage 恢复学习记录与题号');

  console.log('\n[17] 手机设置抽屉：右侧面板开关、遮罩、快捷键拦截与备份衔接');
  const resizeListeners = [];
  let narrow = true;
  const mobileWin = {
    matchMedia: (q) => ({ matches: narrow && /max-width:\s*760px/.test(q), media: q }),
    addEventListener: (t, f) => { if (t === 'resize') resizeListeners.push(f); },
  };
  const envM = createEnv({}, { window: mobileWin });
  const panelOpen = () => envM.api.panelIsOpen();
  const clickPanelBtn = (p) => envM.fire('click', {
    target: { tagName: 'BUTTON', closest: (s) => (s === '[data-p]' ? { dataset: { p } } : null) },
    preventDefault() {},
  });
  ok(!panelOpen() && envM.els['#panelMask'].hidden === true
    && envM.els['#panelToggle'].getAttribute('aria-expanded') === 'false',
    '窄屏默认关闭设置抽屉，遮罩隐藏');
  clickPanelBtn('toggle');
  ok(panelOpen() && envM.els['#panelMask'].hidden === false
    && envM.els['#panelToggle'].getAttribute('aria-expanded') === 'true'
    && envM.document.body.classList.contains('panel-open'),
    '点右上角齿轮打开抽屉，显示遮罩并锁定背景滚动');
  const mSingle = envM.api.BANK.find((q) => q.type === 'single' && q.options && q.options.length > 1);
  envM.api.setState(Object.assign({}, envM.api.st(), {
    mode: 'quiz', kw: '', types: [], collection: 'all', order: 'seq',
    idx: envM.api.pool().findIndex((q) => q.id === mSingle.id),
  }));
  envM.api.syncControls(); envM.api.render();
  const beforeKeys = JSON.stringify(envM.api.st().attempts);
  envM.fire('keydown', { key: envM.api.displayOptions(mSingle)[0].key.toLowerCase() });
  ok(JSON.stringify(envM.api.st().attempts) === beforeKeys && panelOpen(),
    '抽屉打开时快捷键暂停，不会误触背后题目');
  envM.api.openPanel();
  const maskTarget = Object.assign(envM.els['#panelMask'], { closest: () => null });
  envM.fire('click', { target: maskTarget, preventDefault() {} });
  ok(!panelOpen() && envM.els['#panelMask'].hidden === true, '点遮罩关闭抽屉');
  clickPanelBtn('toggle');
  envM.fire('keydown', { key: 'Escape' });
  ok(!panelOpen() && envM.els['#panelMask'].hidden === true
    && !envM.document.body.classList.contains('panel-open'), '按 Esc 关闭抽屉并恢复背景滚动');
  envM.api.openPanel();
  clickPanelBtn('close');
  ok(!panelOpen(), '点抽屉内 × 关闭抽屉');
  envM.api.openPanel();
  const recTarget = {
    tagName: 'BUTTON',
    closest: (s) => (s === '[data-rec]' ? { dataset: { rec: 'open' } }
      : (s === '#settingsPanel' ? envM.els['#settingsPanel'] : null)),
  };
  envM.fire('click', { target: recTarget, preventDefault() {} });
  ok(!panelOpen() && envM.els['#panelMask'].hidden === true && envM.els['#recordModal'].hidden === false,
    '抽屉里点“记录备份”先关抽屉，再打开备份弹窗');
  envM.api.closeRecordModal();
  envM.api.openPanel();
  narrow = false;
  resizeListeners.forEach((fn) => fn());
  ok(!panelOpen() && envM.els['#panelMask'].hidden === true, '从窄屏切回桌面时自动收起抽屉');
  const desktopWin = { matchMedia: (q) => ({ matches: false, media: q }) };
  const envD = createEnv({}, { window: desktopWin });
  envD.api.openPanel();
  ok(!envD.api.panelIsOpen() && envD.els['#panelMask'].hidden === true, '桌面宽屏不启用设置抽屉');
  narrow = true;
  resizeListeners.forEach((fn) => fn());
  ok(envM.document.body.classList.contains('ui-compact') === false, '手机窄屏不启用桌面精简样式');

  console.log('\n[18] 桌面端模块显隐 / 精简版 / 配置随存档同步');
  reset();
  const hideAttr = () => env.document.body.getAttribute('data-ui-hide') || '';
  ok(env.api.effectiveUi().compact === true && env.document.body.classList.contains('ui-compact'),
    '桌面默认按配置启用精简版');
  ok(hideAttr().includes('stat') && hideAttr().includes('cardTags') && !hideAttr().includes('search'),
    '精简版默认隐藏说明性模块并保留搜索等核心功能');
  env.api.openUiModal();
  ok(els['#uiModal'].hidden === false && els['#uiModules'].innerHTML.includes('value="stat"')
    && els['#uiCompact'].checked === true, '界面显示弹层渲染模块开关与当前精简版状态');
  fire('keydown', { key: 'Escape' });
  ok(els['#uiModal'].hidden === true, '按 Esc 关闭界面显示弹层');
  env.api.setUiModule('stat', true);
  ok(!hideAttr().includes('stat') && getSt().ui && getSt().ui.updatedAt > 0,
    '单独打开模块后立即生效并记录配置更新时间');
  const uiSaved = createEnv(env.store);
  ok(uiSaved.api.st().ui && uiSaved.api.st().ui.modules.stat === true
    && uiSaved.api.effectiveUi().modules.stat === true, '模块显示设置写入本地存档并在刷新后恢复');
  env.api.setUiCompact(false);
  ok(getSt().ui.compact === false && env.api.effectiveUi().modules.stat === true
    && !env.document.body.classList.contains('ui-compact'), '关闭精简版恢复全部模块并取消紧凑样式');
  const uiBackup = env.api.buildRecordText();
  const uiParsed = env.api.parseRecordText(uiBackup);
  ok(JSON.parse(uiBackup).state.ui && !uiParsed.error && uiParsed.state.ui.compact === false,
    '学习记录备份包含并可恢复界面配置');
  env.api.resetUi();
  ok(getSt().ui === null && env.api.effectiveUi().compact === true && env.document.body.classList.contains('ui-compact'),
    '恢复默认清掉用户覆盖并回到页面默认配置');

  console.log('\n[19] 桌面端设置齿轮：合并入口 / 云同步浮层 / 回退备份 / 记录按钮分流');
  reset();
  const clickTarget = (dataset, insideSel) => ({
    tagName: 'BUTTON',
    dataset: dataset || {},
    closest(s) {
      if (s === '[data-pc]' && 'pc' in (dataset || {})) return {dataset};
      if (s === '[data-u]' && 'u' in (dataset || {})) return {dataset};
      if (s === '[data-rec]' && 'rec' in (dataset || {})) return {dataset};
      if (insideSel && s === insideSel) return els[s] || true;
      return null;
    },
  });
  const clickPc = (pc) => fire('click', { target: clickTarget({pc}), preventDefault() {} });
  const clickUiEntry = () => fire('click', {
    target: clickTarget({u: 'open'}, '#pcSettingsMenu'), preventDefault() {},
  });
  const clickOutside = () => fire('click', { target: clickTarget({}), preventDefault() {} });
  const clickRecord = () => fire('click', { target: clickTarget({rec: 'open'}), preventDefault() {} });

  clickPc('toggle');
  ok(!els['#pcSettingsMenu'].hidden && els['#pcSettingsBtn'].getAttribute('aria-expanded') === 'true'
    && els['#pcCloudEntry'].hidden === true && els['#pcCloudUnavailable'].hidden === false,
    '桌面齿轮打开设置菜单；云端不可用时隐藏云同步入口并显示不可用说明');
  fire('keydown', { key: 'Escape' });
  ok(els['#pcSettingsMenu'].hidden === true && els['#pcSettingsBtn'].getAttribute('aria-expanded') === 'false',
    '按 Esc 收起桌面设置菜单');
  clickPc('toggle');
  clickUiEntry();
  ok(els['#pcSettingsMenu'].hidden === true && els['#uiModal'].hidden === false,
    '设置菜单点“界面显示”收起菜单并打开原界面弹层');
  fire('keydown', { key: 'Escape' });
  ok(els['#uiModal'].hidden === true, 'Esc 关闭界面显示弹层');

  els['#cloudFold'].hidden = false;
  env.api.syncPcCloudEntry();
  ok(els['#pcCloudEntry'].hidden === false && els['#pcCloudUnavailable'].hidden === true,
    '云端可用时显示设置菜单里的“云同步（可选）”入口');
  clickPc('toggle');
  clickPc('cloud');
  ok(els['#pcSettingsMenu'].hidden === true && els['#cloudFold'].classList.contains('pc-open')
    && els['#cloudFold'].open === true && els['#pcCloudEntry'].getAttribute('aria-expanded') === 'true',
    '点云同步入口复用 #cloudFold 作为桌面右上角浮层并互斥菜单');
  fire('keydown', { key: 'Escape' });
  ok(!els['#cloudFold'].classList.contains('pc-open')
    && els['#pcCloudEntry'].getAttribute('aria-expanded') === 'false',
    'Esc 收起桌面云同步浮层');
  clickPc('cloud');
  clickOutside();
  ok(!els['#cloudFold'].classList.contains('pc-open'), '点击浮层外部收起桌面云同步浮层');
  clickPc('cloud');
  env.api.setUiModule('cloud', false);
  ok(els['#cloudFold'].classList.contains('pc-open') === false && els['#pcCloudEntry'].hidden === true
    && els['#pcCloudUnavailable'].hidden === false
    && els['#pcCloudUnavailable'].textContent.includes('界面显示'), '关闭云同步模块后隐藏入口并收起浮层');
  env.api.resetUi();
  ok(els['#pcCloudEntry'].hidden === false, '恢复默认界面配置后云同步入口重新显示');

  env.api.openRecordModal();
  env.api.closeRecordModal();
  clickRecord();
  ok(els['#recordModal'].hidden === false, '桌面未登录（handleRecordAction 返回 false）点记录按钮仍打开备份弹窗');
  env.api.closeRecordModal();
  const realCloudUI = win.QuizCloudUI;
  let recordSyncCalls = 0;
  win.QuizCloudUI = {handleRecordAction: () => { recordSyncCalls++; return true; }};
  clickRecord();
  ok(recordSyncCalls === 1 && els['#recordModal'].hidden === true,
    '桌面已登录时点记录按钮直接触发现有同步逻辑，不再弹备份弹窗');
  win.QuizCloudUI = {handleRecordAction: () => { recordSyncCalls++; return false; }};
  clickRecord();
  ok(recordSyncCalls === 2 && els['#recordModal'].hidden === false,
    '桌面直接同步逻辑返回 false 时回退打开备份弹窗');
  env.api.closeRecordModal();
  win.QuizCloudUI = realCloudUI;
  env.api.showCloudToast('已同步 v3', 'ok');
  ok(els['#cloudToast'].hidden === false && els['#cloudToast'].textContent === '已同步 v3'
    && els['#cloudToast'].className.includes('ok'), '同步结果轻提示显示文字与成功样式');
  env.api.showCloudToast('', '');
  ok(els['#cloudToast'].hidden === true, '清空提示文字会隐藏轻提示');

  const envMobile = createEnv({}, {window: {matchMedia: (q) => ({matches: /max-width:\s*760px/.test(q), media: q})}});
  let mobileRecordSyncCalls = 0;
  envMobile.window.QuizCloudUI = {handleRecordAction: () => { mobileRecordSyncCalls++; return true; }};
  envMobile.fire('click', {
    target: {tagName: 'BUTTON', dataset: {rec: 'open'}, closest: (s) => s === '[data-rec]' ? {dataset: {rec: 'open'}} : null},
    preventDefault() {},
  });
  ok(mobileRecordSyncCalls === 0 && envMobile.els['#recordModal'].hidden === false,
    '手机端点记录按钮保持打开备份弹窗，不走桌面直接同步');

  console.log('\n[20] 背题模式答案区：模板不夹带空白空行，按答案来源展示提示');
  const ansProbe = {
    id: 999001, type: 'single', stem: '测试题干',
    options: [{key: 'A', text: '甲'}, {key: 'B', text: '乙'}],
    answerLetters: 'A', answerSource: '正确答案', count: 1, sources: ['自测'],
    explain: '测试解析', explainSource: '原页解析',
  };
  const ansCard = api.card(ansProbe, 'mem');
  const ansStart = ansCard.indexOf('<div class="ans"');
  const ansEnd = ansCard.indexOf('<div class="bar"', ansStart);
  const ansHtml = ansCard.slice(ansStart, ansEnd);
  ok(ansCard.includes('<div class="ans" style="display:block"><div class="ans-answer">'),
    '答案区容器与答案块之间没有模板换行/缩进');
  ok(ansHtml.endsWith('</div></div>') && /<\/div><div class="ans-explain"/.test(ansHtml)
    && /<\/div><div class="ans-source"/.test(ansHtml) && !/[\r\n]/.test(ansHtml),
    '答案/解析/来源块连续拼接，答案区不含换行空行');
  ok(ansHtml.includes('解析（原页解析）：测试解析') && !ansHtml.includes('data-ui="answerNote"')
    && !ansCard.includes('答案依据:'), '正确答案展示原页解析且不显示警告或答案依据标签');

  const mineProbe = api.card(Object.assign({}, ansProbe, {id: 999002, answerSource: '我的答案', explainSource: '人工补充'}), 'mem');
  ok(mineProbe.includes('⚠ 该答案取自作业作答记录') && mineProbe.includes('答案依据:我的答案')
    && mineProbe.includes('解析（人工补充）：测试解析'), '我的答案显示作答记录警告、依据标签与解析来源');

  const fixedProbe = api.card(Object.assign({}, ansProbe, {id: 999003, answerSource: '人工校对', explainSource: '人工补充'}), 'mem');
  ok(fixedProbe.includes('人工核对补充') && !fixedProbe.includes('作业作答记录')
    && fixedProbe.includes('答案依据:人工校对'), '人工校对显示核对说明，不误用我的答案警告');

  const emptyProbe = api.card(Object.assign({}, ansProbe, {
    id: 999004, answerLetters: '', answer: '', answerSource: '原页无答案', explain: '', explainSource: '',
  }), 'mem');
  ok(emptyProbe.includes('原页未提供答案') && emptyProbe.includes('答案依据:原页无答案')
    && !emptyProbe.includes('（未标注，以课本为准）'), '原页无答案使用明确空答案文案');

  console.log('\n[20] 单科页 R1/R2/R3/R10：剩余题口径、答对移出开关、会话保留、样式回归');
  {
    const envR = createEnv({});
    const rApi = envR.api;
    const rSt = () => rApi.st();
    const rWrongPick = (q) => {
      const right = (q.answerLetters || '').split('').sort().join('');
      return ['A', 'B', 'C', 'D'].filter(k => !right.includes(k)).slice(0, 1);
    };
    // R1 口径：剩余题 = 没答对过 且 不在错题集
    rApi.setState({mode: 'quiz', collection: 'remain', types: [], kw: '', order: 'seq', idx: 0,
      right: {3: 1}, wrong: {1: {pick: '', at: 10}}, attempts: {}});
    rApi.syncControls();
    const rPool = rApi.basePool();
    ok(rPool.length === rApi.BANK.length - 2 && rPool.every(q => !rSt().right[q.id] && !rSt().wrong[q.id]),
      'R1 剩余题同时排除已掌握(3)与错题(1)');
    // R3：剩余题答错当次保留可回看，刷新后才消失
    const rq = rApi.pool()[0];
    rApi.judge(rWrongPick(rq));
    ok(rSt().wrong[rq.id] && rApi.sessionKeptIds().includes(rq.id) && rApi.pool().some(q => q.id === rq.id),
      'R3 剩余题答错后进会话保留集，当次仍留在列表');
    // 保留 rq 的错题记录（否则刷新后 rq 又会符合剩余口径），只重置会话外状态验证 X 自评。
    rApi.setState(Object.assign({}, rSt(), {mode: 'quiz', collection: 'remain', types: [], kw: '', order: 'seq', idx: 0}));
    // 跳过已答错但仍被会话保留的 rq 等题，选一道还没进 sessionKept 的剩余题验证 X 自评保留。
    const rc = rApi.pool().find(q => !rApi.sessionKeptIds().includes(q.id));
    rSt().idx = rApi.pool().indexOf(rc);
    rApi.markByKey(false);
    ok(rApi.sessionKeptIds().includes(rc.id) && rApi.pool().some(q => q.id === rc.id),
      'R3 剩余题按 X 自评（markByKey）同样当次保留可回看');
    const rReload = createEnv(envR.store);
    ok(rReload.api.sessionKeptIds().length === 0 && !rReload.api.basePool().some(q => q.id === rq.id),
      'R3 刷新（新会话）后 sessionKept 为空，答过题从剩余题消失');
    // R2 开关关闭：答对不移出错题集
    rApi.setState({mode: 'quiz', collection: 'wrong', types: [], kw: '', order: 'seq', idx: 0,
      right: {}, attempts: {}, wrong: {4: {pick: '', at: 5}}, opts: {dropWrongOnCorrect: false, optsAt: 1}});
    rApi.syncControls();
    ok(envR.els['#cfgDropWrong'].checked === false, 'R2 #cfgDropWrong 回填未勾选（opts=false）');
    const rWrongQ = rApi.pool()[0];
    rApi.judge((rWrongQ.answerLetters || '').split('').sort());
    ok(rSt().wrong[rWrongQ.id] && rSt().right[rWrongQ.id] === 1,
      'R2 关闭开关后错题集答对：计入已掌握但仍留在错题集');
    ok(envR.els['#box'].innerHTML.includes('已答对·按设置保留'), 'R2 保留模式题卡出现「已答对·按设置保留」标签');
    envR.els['#cfgDropWrong'].checked = true;
    envR.els['#cfgDropWrong'].onchange();
    ok(rSt().opts.dropWrongOnCorrect === true && rSt().opts.optsAt > 1, 'R2 勾选变更写 st.opts 并刷新 optsAt');
    const rSaveKey = Object.keys(envR.store).find(k => k.startsWith('xxtquiz::') && !k.endsWith('::cloud'));
    ok(rSaveKey && JSON.parse(envR.store[rSaveKey]).opts.dropWrongOnCorrect === true, 'R2 开关状态落盘 localStorage');
    // R2 默认开启：答对自动移出错题集（老行为不变）
    rApi.setState({mode: 'quiz', collection: 'all', right: {}, attempts: {}, wrong: {9: {pick: '', at: 1}}});
    ok(rSt().opts && rSt().opts.dropWrongOnCorrect === true, 'R2 无 opts 的存档归一化回默认开启');
    rApi.recordAttempt(rApi.BANK.find(q => q.id === 9), true, '');
    ok(rSt().wrong[9] === undefined && rSt().right[9] === 1, 'R2 默认开启：答对自动移出错题集');
    // R2 备份 round-trip 保留 opts
    rApi.setState({mode: 'quiz', collection: 'all', right: {}, attempts: {},
      wrong: {3: {pick: 'A', at: 1}}, opts: {dropWrongOnCorrect: false, optsAt: 99}});
    const backR = rApi.parseRecordText(rApi.buildRecordText());
    ok(!backR.error && backR.state.opts.dropWrongOnCorrect === false && backR.state.opts.optsAt === 99,
      'R2 单科备份 round-trip 保留 opts');
    // R10/文案：设置面板结构 + 空态口径 + 不引入整体压暗锁样式
    ok(html.includes('id="practiceFold"') && html.includes('答对后自动移出错题集')
      && html.indexOf('id="practiceFold"') < html.indexOf('id="wrongBar"'),
      'R2 折叠区「刷题设置」在 #wrongBar 上方且含开关文案');
    ok(html.includes('剩余题 = 没答对过、且不在错题集的题'), 'R1 空态文案说明剩余题新口径');
    ok(!html.includes('.opt.locked{cursor:default;opacity:.62}'), '判题锁样式不整体压暗（单科页已引入判题锁，但沿用只降饱和的写法）');
  }

  {
    // R9 单科离线页模考配比：注册表未配置 → null → 回落 60/5/10；配置后按科目配比抽题。
    ok(html.includes('const EXAM_RATIO = null;'), 'R9 未配置 exam 配比的科目注入 null');
    ok(src.includes("take('single', ratio.single)") && !src.includes("take('single', 60)"),
      'R9 模考抽题改用配比变量，不再硬编码 60/5/10');
    const defEnv = createEnv();
    const defRatio = defEnv.api.examRatioOf();
    ok(defRatio.single === 60 && defRatio.multi === 5 && defRatio.judge === 10,
      'R9 EXAM_RATIO 为 null 时回落默认 60/5/10（旧行为不变）');
    defEnv.els['#mode'].value = 'exam';
    defEnv.api.setState({mode: 'exam', types: [], collection: 'all', idx: 0, exam: null});
    defEnv.api.render();
    const defExam = defEnv.api.st().exam;
    // 默认配比远大于样本量（7 单选 / 1 多选 / 2 判断）→ 客观题应被全部抽走
    ok(defExam && defExam.ids.length === 10, 'R9 默认配比下样本题库客观题全部入卷（10 题）');

    // 注入思政同款配比（40/15/15 的等比小样 2/1/1），验证按科目取题
    const patched = src.replace('const EXAM_RATIO = null;', 'const EXAM_RATIO = {single: 2, multi: 1, judge: 1};');
    ok(patched !== src, 'R9 测试用的 EXAM_RATIO 注入点存在');
    const pEnv = createEnv(null, {source: patched});
    const pRatio = pEnv.api.examRatioOf();
    ok(pRatio.single === 2 && pRatio.multi === 1 && pRatio.judge === 1, 'R9 注入科目配比后 examRatioOf 生效');
    pEnv.els['#mode'].value = 'exam';
    pEnv.api.setState({mode: 'exam', types: [], collection: 'all', idx: 0, exam: null});
    pEnv.api.render();
    const pExam = pEnv.api.st().exam;
    ok(pExam && pExam.ids.length === 4, 'R9 按科目配比组卷共 4 题（2 单选 + 1 多选 + 1 判断）');
    const pExamIds = pExam ? pExam.ids : [];
    const pTypes = pExamIds.map(id => pEnv.api.BANK.find(q => q.id === id).type);
    ok(pExamIds.length === 4 && pTypes.filter(t => t === 'single').length === 2
      && pTypes.filter(t => t === 'multi').length === 1 && pTypes.filter(t => t === 'judge').length === 1,
      'R9 按科目配比组卷：2 单选 + 1 多选 + 1 判断');
  }

  console.log('\n[21] 单科页本轮：题型计数 / 重新刷题 / held 跳题 / lastId 恢复 / 本地快照');
  {
    // ---- #1 题型计数随集合与关键词变化，且不受已选题型影响 ----
    const envC = createEnv({});
    const cApi = envC.api;
    const grp = (q) => (['single', 'multi', 'judge'].includes(q.type) ? q.type : 'short');
    const tally = (list) => {
      const out = {single: 0, multi: 0, judge: 0, short: 0};
      list.forEach((q) => { out[grp(q)] += 1; });
      return out;
    };
    const sameCounts = (a, b) => ['single', 'multi', 'judge', 'short'].every((k) => a[k] === b[k]);
    cApi.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 0});
    ok(sameCounts(cApi.currentTypeCounts(), tally(cApi.BANK)), '#1 全库题型计数与题库一致');
    cApi.setState({types: ['judge']});
    ok(sameCounts(cApi.currentTypeCounts(), tally(cApi.BANK)), '#1 已选题型不改变计数（忽略 types）');
    const kwQ = cApi.BANK.find((q) => q.stem && q.stem.length >= 4);
    const kwSeg = kwQ.stem.slice(1, 4);
    cApi.setState({types: [], kw: kwSeg}); cApi.setKw(kwSeg);
    ok(sameCounts(cApi.currentTypeCounts(),
      tally(cApi.BANK.filter((q) => (q.stem || '').toLowerCase().includes(kwSeg.toLowerCase())))),
      '#1 关键词筛选后题型计数按匹配题集重算');
    const wMini = cApi.BANK.slice(0, 3);
    cApi.setState({kw: '', collection: 'wrong',
      wrong: Object.fromEntries(wMini.map((q, i) => [q.id, {pick: '', at: i + 1}]))});
    cApi.setKw('');
    ok(sameCounts(cApi.currentTypeCounts(), tally(wMini)), '#1 错题集合只统计错题集内题目');
    const ems = ['single', 'multi', 'judge', 'short'].map((k) => ({
      key: k, textContent: '',
      getAttribute: (n) => (n === 'data-type-count' ? k : null),
    }));
    envC.els['#types'].querySelectorAll = (sel) => (sel === 'em[data-type-count]' ? ems : []);
    cApi.setState({collection: 'all', types: [], kw: '', wrong: {}});
    cApi.setKw('');
    cApi.refreshTypeCounts();
    const allC = tally(cApi.BANK);
    ok(ems.every((em) => em.textContent === String(allC[em.key])),
      '#1 refreshTypeCounts 只回写题型胶囊旁数量');

    // ---- #2 重新刷题：温和/彻底、备份下载、二次确认、弹窗互斥 ----
    const envR = createEnv({});
    const rApi = envR.api;
    const rSt = () => rApi.st();
    const qR = rApi.BANK.slice(0, 3);
    const seedR = () => ({
      mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 2,
      attempts: {[qR[0].id]: {total: 2, wrong: 1, lastWrongAt: 5, lastPick: 'A'}},
      wrong: {[qR[0].id]: {pick: 'A', at: 5}, [qR[2].id]: {pick: 'B', at: 6}},
      right: {[qR[1].id]: 1}, done: {[qR[1].id]: 1, [qR[0].id]: 0},
      revealed: {[qR[1].id]: 1}, picks: {[qR[0].id]: ['A']},
      opts: {dropWrongOnCorrect: true, optsAt: 1},
    });
    rApi.setState(seedR()); rApi.syncControls(); rApi.render();
    ok(rApi.resetAction('open') === true && envR.els['#resetModal'].hidden === false
      && envR.els['#resetHard'].checked === false && envR.els['#resetBackup'].checked === true,
      '#2 打开弹窗默认温和模式并勾选先下载备份');
    envR.fire('keydown', {key: 'Escape'});
    ok(envR.els['#resetModal'].hidden === true, '#2 弹窗打开时 Esc 取消关闭');
    rApi.openRecordModal();
    ok(rApi.resetAction('open') === false && envR.els['#resetModal'].hidden === true,
      '#2 其它弹窗打开时不叠加重新刷题弹窗');
    rApi.closeRecordModal();
    envR.fire('click', {target: {tagName: 'BUTTON', dataset: {reset: 'open'},
      closest: (s) => (s === '[data-reset]' ? {dataset: {reset: 'open'}} : null)}, preventDefault() {}});
    ok(envR.els['#resetModal'].hidden === false, '#2 设置区 [data-reset=open] 点击打开弹窗');
    const downloads = [];
    envR.document.createElement = () => {
      const a = {download: '', click() { downloads.push(a.download); }};
      return a;
    };
    const mild = rApi.resetAction('confirm');
    ok(mild === true && downloads.length === 1 && /学习记录-\d{4}-\d{2}-\d{2}\.json$/.test(downloads[0])
      && envR.els['#resetModal'].hidden === true, '#2 温和重置确认前先下载 .json 备份');
    ok(Object.keys(rSt().done).length === 0 && Object.keys(rSt().revealed).length === 0
      && Object.keys(rSt().picks).length === 0 && rSt().idx === 0 && rSt().exam === null
      && rSt().attempts[qR[0].id].total === 2 && !!rSt().wrong[qR[0].id] && rSt().right[qR[1].id] === 1
      && envR.els['#cloudToast'].textContent.includes('已重新开始刷题'),
      '#2 温和重置清本轮进度，保留答题统计/已掌握/错题本');
    rApi.setState(seedR()); rApi.syncControls(); rApi.render();
    rApi.resetAction('open'); envR.els['#resetBackup'].checked = false;
    const dlBefore = downloads.length;
    ok(rApi.resetAction('confirm') === true && downloads.length === dlBefore,
      '#2 取消勾选备份时重置不下载文件');
    let hardAsked = 0;
    const envHNo = createEnv({}, {confirm: (msg) => { hardAsked += 1; return /彻底重置/.test(msg) ? false : true; }});
    const hNo = envHNo.api;
    hNo.setState(seedR()); hNo.syncControls(); hNo.render();
    hNo.resetAction('open'); envHNo.els['#resetHard'].checked = true;
    const beforeHard = JSON.stringify(hNo.st().attempts);
    ok(hNo.resetAction('confirm') === false && hardAsked === 1
      && JSON.stringify(hNo.st().attempts) === beforeHard && Object.keys(hNo.st().done).length > 0
      && envHNo.els['#resetModal'].hidden === false,
      '#2 彻底重置二次确认取消时保留全部状态且弹窗不关闭');
    const envHYes = createEnv({}, {confirm: (msg) => { hardAsked += 1; return /彻底重置/.test(msg); }});
    const hYes = envHYes.api;
    const hardDl = [];
    envHYes.document.createElement = () => {
      const a = {download: '', click() { hardDl.push(a.download); }};
      return a;
    };
    hYes.setState(seedR()); hYes.syncControls(); hYes.render();
    hYes.resetAction('open'); envHYes.els['#resetHard'].checked = true;
    const hardOk = hYes.resetAction('confirm');
    ok(hardOk === true && hardAsked === 2 && hardDl.length === 1
      && Object.keys(hYes.st().attempts).length === 0 && Object.keys(hYes.st().right).length === 0
      && Object.keys(hYes.st().wrong).length === 0 && hYes.st().idx === 0
      && envHYes.els['#cloudToast'].textContent.includes('彻底重置'),
      '#2 彻底重置确认后清空答题统计/已掌握/错题本并提示');

    // ---- #3 held 持有题：仍在池中前进/池尾停留；离开集合夹到原位置 ----
    const envHd = createEnv({});
    const hApi = envHd.api;
    const hSt = () => hApi.st();
    const hPair = hApi.BANK.filter((q) => (q.type === 'single' || q.type === 'judge') && q.answerLetters).slice(0, 3);
    const mkHeldWrong = () => Object.fromEntries(hPair.map((q, i) => [q.id, {pick: '', at: i + 1}]));
    const setHeldState = (idx, drop) => {
      hApi.setState({mode: 'quiz', collection: 'wrong', types: [], kw: '', order: 'seq', idx,
        wrong: mkHeldWrong(), right: {}, attempts: {}, done: {},
        opts: {dropWrongOnCorrect: drop, optsAt: 1}});
      hApi.syncControls(); hApi.render();
      return hApi.pool();
    };
    const ansOf = (q) => (q.answerLetters || '').split('').sort();
    let hp = setHeldState(0, false);
    hApi.judge(ansOf(hp[0]));
    hApi.next();
    ok(hSt().idx === 1 && hApi.pool()[1].id === hp[1].id,
      '#3 持有题仍在池中（关闭移出）：next 前进一题');
    hp = setHeldState(2, false);
    hApi.judge(ansOf(hp[2]));
    hApi.next();
    ok(hSt().idx === 2 && hApi.pool()[2].id === hp[2].id,
      '#3 池尾持有题仍在池中：next 停在最后一题不越界');
    hp = setHeldState(1, true);
    hApi.judge(ansOf(hp[1]));
    ok(hSt().wrong[hp[1].id] === undefined, '#3 默认设置下答对后错题记录立即移出');
    hApi.next();
    const hpNext = hApi.pool();
    ok(hpNext.length === 2 && hSt().idx === 1 && hpNext[1].id === hp[2].id,
      '#3 持有题离开集合（中间位置）：next 取 min(原位置, 池尾) 即下一题');
    hp = setHeldState(2, true);
    hApi.judge(ansOf(hp[2]));
    hApi.next();
    const hpTail = hApi.pool();
    ok(hpTail.length === 2 && hSt().idx === 1 && hpTail[1].id === hp[1].id,
      '#3 池尾持有题离开集合：next 夹到新的池尾');

    // ---- #4a lastId 恢复：刷新恢复位置、改筛选不跳回、剩余题离开集合定位后一题 ----
    const sharedId = {};
    const envIdA = createEnv(sharedId);
    const idA = envIdA.api;
    idA.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 2});
    idA.syncControls(); idA.render();
    const idKey = Object.keys(sharedId).find((k) => k.startsWith('xxtquiz::') && !k.includes('::snap') && !k.endsWith('::cloud'));
    const savedIdQ = idA.pool()[2];
    ok(idA.st().lastId === savedIdQ.id && !!idKey && JSON.parse(sharedId[idKey]).lastId === savedIdQ.id,
      '#4a render 记录当前题 lastId 并随本地存档落盘');
    const envIdB = createEnv(sharedId);
    ok(envIdB.api.st().idx === 2 && envIdB.api.pool()[2].id === savedIdQ.id,
      '#4a 刷新后按 lastId 恢复上次题目位置');
    envIdB.els['#kw'].value = '不存在的关键词xyz';
    envIdB.els['#kw'].oninput();
    envIdB.els['#kwClear'].onclick();
    ok(envIdB.api.st().idx === 0 && envIdB.api.restoreLastIdPending() === false,
      '#4a 改关键词并清空后保持第 1 题，不按旧 lastId 跳回');
    envIdB.api.applyModeSwitch('mem');
    ok(envIdB.api.restoreLastIdPending() === false, '#4a 切换模式清空 lastId 恢复标记');
    const sharedGone = {};
    const envG0 = createEnv(sharedGone);
    const g0 = envG0.api;
    g0.setState({mode: 'quiz', collection: 'remain', types: [], kw: '', order: 'seq', idx: 0,
      right: {}, wrong: {}, attempts: {}, done: {}});
    g0.syncControls(); g0.render();
    const gKey = Object.keys(sharedGone).find((k) => k.startsWith('xxtquiz::') && !k.includes('::snap') && !k.endsWith('::cloud'));
    const goneQ = g0.BANK[Math.min(4, g0.BANK.length - 2)];
    const rawG = JSON.parse(sharedGone[gKey]);
    rawG.right = {[String(goneQ.id)]: 1};
    rawG.lastId = goneQ.id; rawG.idx = 0;
    sharedGone[gKey] = JSON.stringify(rawG);
    const envG = createEnv(sharedGone);
    const gPool = envG.api.pool();
    const expectGoneNext = g0.BANK.slice(g0.BANK.indexOf(goneQ) + 1).find((q) => !rawG.right[String(q.id)]);
    const atG = expectGoneNext ? gPool.findIndex((q) => q.id === expectGoneNext.id) : -1;
    ok(atG >= 0 && envG.api.st().idx === atG && gPool[atG].id === expectGoneNext.id
      && envG.els['#cloudToast'].hidden === false
      && envG.els['#cloudToast'].textContent.includes('上次题目已离开「剩余题」'),
      '#4a 剩余题 lastId 已答对离开集合：定位到其后一题并轻提示');
    const sharedF = {};
    const envF0 = createEnv(sharedF);
    const f0 = envF0.api;
    f0.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: 3});
    f0.syncControls(); f0.render();
    const fKey = Object.keys(sharedF).find((k) => k.startsWith('xxtquiz::') && !k.includes('::snap') && !k.endsWith('::cloud'));
    const rawF = JSON.parse(sharedF[fKey]);
    rawF.lastId = 987654; rawF.idx = 3;
    sharedF[fKey] = JSON.stringify(rawF);
    const envF = createEnv(sharedF);
    ok(envF.api.st().idx === 3, '#4a 非剩余题找不到 lastId 时回落存档 idx');

    // ---- #4b 本地滚动快照：去重、10 份轮转、弹窗列表、恢复、损坏保护、配额降级 ----
    const sharedS = {};
    const envS = createEnv(sharedS);
    const sApi = envS.api;
    ok(!!sApi.snaps() && sApi.snaps().list().length === 0, '#4b 单科页挂载本地快照仓库（初始为空）');
    sApi.openRecordModal();
    ok(envS.els['#recordSnaps'].innerHTML.includes('暂无本地快照'), '#4b 无快照时备份弹窗显示空态说明');
    sApi.closeRecordModal();
    sApi.resetProgress(false);
    const list1 = sApi.snaps().list();
    sApi.resetProgress(false);
    ok(list1.length === 1 && sApi.snaps().list().length === 1, '#4b 内容相同快照自动去重');
    for (let i = 0; i < 12; i++) {
      envS.els['#kw'].value = '轮转' + i;
      envS.els['#kw'].oninput();
    }
    const list2 = sApi.snaps().list();
    ok(list2.length === 10 && new Set(list2.map((it) => it.slot)).size === 10
      && list2.every((it) => it.slot >= 0 && it.slot < 10), '#4b 环形保留最近 10 份，slot 不重复');
    sApi.openRecordModal();
    const snapsHtml = envS.els['#recordSnaps'].innerHTML;
    ok((snapsHtml.match(/data-snap="/g) || []).length === 10 && snapsHtml.includes('恢复此快照'),
      '#4b 备份弹窗列出 10 份快照并带恢复按钮');
    sApi.closeRecordModal();
    const sharedRS = {};
    const envRS = createEnv(sharedRS);
    const rs = envRS.api;
    const qJ = rs.BANK.find((q) => (q.type === 'single' || q.type === 'judge') && q.answerLetters);
    const posJ = rs.BANK.indexOf(qJ);
    rs.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: posJ,
      attempts: {}, wrong: {}, right: {}, done: {}, picks: {}, revealed: {}});
    rs.syncControls(); rs.render();
    rs.judge((qJ.answerLetters || '').split('').sort());
    const snapA = rs.snaps().list()[0];
    ok(!!snapA && snapA.summary.right >= 1 && snapA.summary.done >= 1,
      '#4b 判题保存生成带已做/正确统计摘要的快照');
    rs.resetProgress(false);
    const snapsTwo = rs.snaps().list();
    ok(snapsTwo.length === 2 && snapsTwo[0].slot !== snapsTwo[1].slot, '#4b 状态变化后新增一份快照');
    const restored = rs.restoreSnapshot(snapA.slot);
    ok(restored === true && rs.st().done[qJ.id] === 1
      && rs.st().idx === rs.pool().findIndex((q) => q.id === qJ.id)
      && envRS.els['#recordMsg'].textContent.includes('已从本地快照恢复'),
      '#4b 恢复旧快照：回滚状态并按快照 lastId 定位题目');
    const envRSNo = createEnv(sharedRS, {confirm: () => false});
    const stateNo = JSON.stringify(envRSNo.api.st());
    ok(envRSNo.api.restoreSnapshot(snapA.slot) === false && JSON.stringify(envRSNo.api.st()) === stateNo,
      '#4b 取消确认时不改动当前状态');
    const badSlot = envRSNo.api.snaps().list()[0].slot;
    const badKey = Object.keys(envRSNo.store).find((k) => k.endsWith('::snap::' + badSlot));
    envRSNo.store[badKey] = '{损坏';
    ok(envRSNo.api.restoreSnapshot(badSlot) === false
      && envRSNo.els['#recordMsg'].textContent.includes('损坏'),
      '#4b 快照正文损坏时拒绝恢复并提示');
    ok(envRSNo.api.restoreSnapshot(999) === false
      && envRSNo.els['#recordMsg'].textContent.includes('不存在'),
      '#4b 快照缺失时拒绝恢复并提示');
    const qCore = envRSNo.window.QuizCore;
    const qStore = {};
    let failNextSnap = false;
    const qStorage = {
      getItem: (k) => (k in qStore ? qStore[k] : null),
      setItem: (k, v) => {
        if (failNextSnap && /::snap::\d+$/.test(k)) { failNextSnap = false; throw new Error('quota'); }
        qStore[k] = String(v);
      },
      removeItem: (k) => { delete qStore[k]; },
    };
    const qSnaps = qCore.createSnapshotStore(qStorage, 'qkey');
    for (let i = 0; i < 5; i++) qSnaps.write({idx: i, done: {}, right: {}, wrong: {}});
    failNextSnap = true;
    const qRes = qSnaps.write({idx: 99, done: {}, right: {}, wrong: {}});
    ok(qRes.added === true && qRes.degraded === true && qSnaps.list().length === 3
      && qSnaps.list()[0].summary.idx === 99
      && String(qSnaps.readText(qSnaps.list()[0].slot)).includes('"idx":99'),
      '#4b 配额不足时降级为保留最近 3 份快照');
  }

  console.log('\n[13] 填空题自动校验：草稿持久化 / 宽松严格模式 / Enter 判题 / 匹配提示');
  {
    const envB = createEnv();
    const bApi = envB.api;
    const bEls = envB.els;
    const bWin = envB.window;
    const bSaveKey = () => Object.keys(envB.store).find(k => k.startsWith('xxtquiz::')
      && !k.includes('::snap') && !k.endsWith('::cloud'));
    const bSaved = () => JSON.parse(envB.store[bSaveKey()] || '{}');
    const blankId = 99001;
    const blankQ = {
      id: blankId, type: 'blank', stem: '英译中：交流的 ____', options: [], answerLetters: '',
      answer: 'communication/communicative', answerSource: '正确答案', count: 1, sources: ['自测-填空'],
      explain: 'communication / communicative 均可。', explainSource: '人工补充',
    };
    // 插在最后一题之前：判对后要有一题可自动跳。
    bApi.BANK.splice(bApi.BANK.length - 1, 0, blankQ);
    const posB = bApi.BANK.indexOf(blankQ);
    const shortQ = bApi.BANK.find(q => q.type === 'short');
    const posShort = bApi.BANK.indexOf(shortQ);
    const noteTarget = (id, value) => ({tagName: 'TEXTAREA', dataset: {note: String(id)}, value});
    const enterOn = (id, value, extra) => Object.assign({key: 'Enter'}, {target: noteTarget(id, value)}, extra || {});
    // 翻题脚手架：保留学习与设置状态（含草稿、判定模式），只按 patch 改动局部字段。
    const gotoB = (patch) => {
      const cur = bApi.st();
      bApi.setState(Object.assign({
        mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq',
        attempts: cur.attempts, wrong: cur.wrong, right: cur.right, done: cur.done,
        picks: cur.picks, revealed: cur.revealed, notes: cur.notes, opts: cur.opts,
      }, patch || {}));
      bApi.syncControls();
      bWin.__v = null;
      bApi.render();
    };
    // 判题锁按「模式+题序+题目 id」签名解除，所以脚手架先停在下一题再回到填空题。
    const gotoBlank = (patch) => {
      gotoB(Object.assign({idx: posB + 1}, patch || {}));
      gotoB(Object.assign({idx: posB}, patch || {}));
    };
    const typeOf = () => bApi.pool()[bApi.st().idx];

    ok(html.includes('.hint.match-hint{display:block}') && html.includes('id="cfgAnswerMode"')
      && html.includes('宽松（忽略大小写、标点和空白）') && html.includes('严格（仅合并连续空白）'),
      '模板内置匹配提示样式与宽松/严格判定模式设置项');
    ok(bApi.answerMode() === 'lenient' && bEls['#cfgAnswerMode'].value === 'lenient',
      '单科页未配置时默认宽松模式并回填下拉框');
    ok(bApi.blankAnswerParts(blankQ).join('|') === 'communication|communicative',
      '参考答案按 / 拆成多个可接受写法');
    ok(bApi.normalizeAnswerText('  a\n\tb  ', 'strict') === 'a b'
      && bApi.normalizeAnswerText('A', 'strict') === 'A' && bApi.normalizeAnswerText('A, b!', 'lenient') === 'ab',
      '严格模式只合并连续空白，宽松模式忽略大小写/标点/空白');
    ok(bApi.answerMatches(blankQ, 'Communicative!', 'lenient') === true
      && bApi.answerMatches(blankQ, '  communication  ', 'lenient') === true
      && bApi.answerMatches(blankQ, 'Communication', 'strict') === false
      && bApi.answerMatches(blankQ, ' communication ', 'strict') === true
      && bApi.answerMatches({answer: ''}, 'x', 'lenient') === null,
      '宽松匹配任一种写法、严格区分大小写、无参考答案返回 null');

    gotoBlank();
    ok(typeOf().id === blankId && typeOf().type === 'blank', '定位到新增的填空题');
    ok(bEls['#box'].innerHTML.includes('data-note="' + blankId + '"')
      && bEls['#box'].innerHTML.includes('按 Enter 检查')
      && bEls['#box'].innerHTML.includes('data-a="check-blank"')
      && !bEls['#box'].innerHTML.includes('data-a="self-ok"'),
      '填空题渲染草稿输入框与「检查答案」按钮（未显示自评按钮）');
    let bPrevented = false;
    envB.fire('keydown', enterOn(blankId, '', {preventDefault: () => { bPrevented = true; }}));
    ok(bPrevented && bApi.st().revealed[blankId] === 1 && bApi.st().attempts[blankId] === undefined
      && bEls['#box'].innerHTML.includes('data-a="self-ok"') && bEls['#box'].innerHTML.includes('data-a="self-no"'),
      '空草稿按 Enter 只显示答案并给出自评按钮（不记作答）');

    gotoBlank({revealed: {}, attempts: {}, wrong: {}, right: {}, done: {}});
    envB.fire('input', {target: noteTarget(blankId, '  communication  ')});
    ok(bApi.st().notes[blankId] === '  communication  ' && bSaved().notes[blankId] === '  communication  ',
      '输入草稿立即写入状态并同步落盘 localStorage');
    bApi.render();
    ok(bEls['#box'].innerHTML.includes('data-note="' + blankId + '">  communication  </textarea>'),
      '重绘后输入框回填已保存草稿（不再被清空）');
    envB.fire('keydown', enterOn(blankId, '  communication  '));
    ok(bApi.st().attempts[blankId].total === 1 && bApi.st().attempts[blankId].wrong === 0
      && bApi.st().right[blankId] === 1 && bApi.st().done[blankId] === 1 && bApi.st().idx === posB
      && bWin.__v && bWin.__v.ok === true && bWin.__v.text === true && bWin.__v.mode === 'lenient'
      && bEls['#box'].innerHTML.includes('✔ 正确，自动进入下一题')
      && bEls['#box'].innerHTML.includes('你填：  communication  ')
      && bEls['#box'].innerHTML.includes('（宽松模式）'),
      '宽松模式 Enter 判对：记录已掌握并展示「你填 / 正确」对比');
    await sleep(750);
    ok(bApi.st().idx === posB + 1 && bApi.pool()[posB + 1].id !== blankId, '判对 650ms 后自动进入下一题');
    ok(bSaved().notes[blankId] === '  communication  ', '草稿随学习记录一起保存在本机存档');

    gotoBlank();
    ok(bEls['#box'].innerHTML.includes('data-note="' + blankId + '">  communication  </textarea>')
      && bEls['#box'].innerHTML.includes('data-ui="matchHint"')
      && bEls['#box'].innerHTML.includes('✔ 与参考答案匹配')
      && bEls['#box'].innerHTML.includes('（宽松模式，仅供参考）')
      && !bEls['#box'].innerHTML.includes('请自行判断'),
      '翻回该题：草稿回填并显示匹配提示（填空题不带「请自行判断」）');

    gotoBlank({notes: {}});
    bEls['#cfgAnswerMode'].value = 'strict';
    bEls['#cfgAnswerMode'].onchange();
    ok(bApi.st().opts.answerMode === 'strict' && bApi.st().opts.optsAt > 0
      && bSaved().opts.answerMode === 'strict',
      '设置面板切到严格模式：写入 st.opts（带 optsAt）并落盘');
    envB.fire('input', {target: noteTarget(blankId, 'Communication')});
    envB.fire('keydown', enterOn(blankId, 'Communication'));
    ok(bApi.st().attempts[blankId].total === 2 && bApi.st().attempts[blankId].wrong === 1
      && !!bApi.st().wrong[blankId] && bApi.st().right[blankId] === undefined
      && bApi.st().done[blankId] === 0 && bWin.__v && bWin.__v.ok === false && bWin.__v.mode === 'strict'
      && bEls['#box'].innerHTML.includes('✘ 答错了') && bEls['#box'].innerHTML.includes('（严格模式）')
      && bApi.st().idx === posB,
      '严格模式大小写不一致判错：记入错题集、停在当前题展示对比');
    await sleep(750);
    ok(bApi.st().idx === posB, '答错不会自动跳题');

    gotoBlank();
    bEls['#cfgAnswerMode'].value = 'lenient';
    bEls['#cfgAnswerMode'].onchange();
    envB.fire('input', {target: noteTarget(blankId, '  Communicative!!  ')});
    envB.fire('click', {target: {tagName: 'BUTTON', dataset: {a: 'check-blank'}, closest: s => (s === '[data-a]' ? {dataset: {a: 'check-blank'}} : null)}});
    ok(bApi.st().attempts[blankId].total === 3 && bApi.st().attempts[blankId].wrong === 1
      && bApi.st().right[blankId] === 1 && bApi.st().wrong[blankId] === undefined
      && bWin.__v && bWin.__v.ok === true,
      '点击「检查答案」与 Enter 等价：宽松模式判对并按默认设置移出错题集');
    ok(bApi.st().idx === posB, '判对后停留在当前题等待自动跳题');
    envB.fire('keydown', enterOn(blankId, '  Communicative!!  '));
    ok(bApi.st().idx === posB + 1 && bApi.st().attempts[blankId].total === 3,
      '已判定后再次按 Enter 立即下一题（不重复计次）');

    // ---- 判定后输入框锁住：与单选/多选一致，一道题只答一次 ----
    await sleep(750);
    gotoBlank();
    envB.fire('input', {target: noteTarget(blankId, 'communication')});
    const lockedTotalBefore = bApi.st().attempts[blankId].total;
    envB.fire('keydown', enterOn(blankId, 'communication'));
    const lockedStub = bEls['#box'].querySelector('textarea[data-note]');
    const lockedHtml = bEls['#box'].innerHTML;
    ok(bApi.st().attempts[blankId].total === lockedTotalBefore + 1 && bWin.__v && bWin.__v.ok === true,
      '重新作答该题（新的一次访问）：先正常判定一次');
    ok(lockedStub && lockedStub.readonly === true && lockedStub.dataset.note === String(blankId)
      && lockedStub.placeholder === '本题已判定，翻题后可重做'
      && lockedHtml.includes('readonly aria-readonly="true"')
      && lockedHtml.includes('本题已判定，翻题后可重做'),
      '判定后填空输入框变只读并提示「本题已判定，翻题后可重做」（草稿仍可复制）');
    ok(!lockedHtml.includes('data-a="check-blank"') && !lockedHtml.includes('data-a="self-ok"')
      && !lockedHtml.includes('data-a="self-no"'),
      '判定后不再出现「检查答案」与自评按钮（点了也不会二次判定）');
    const statSnapB = () => JSON.stringify({
      attempts: bApi.st().attempts, right: bApi.st().right, wrong: bApi.st().wrong, done: bApi.st().done,
    });
    const lockedSnapBefore = statSnapB();
    envB.fire('click', {target: {tagName: 'BUTTON', dataset: {a: 'check-blank'}, closest: s => (s === '[data-a]' ? {dataset: {a: 'check-blank'}} : null)}});
    envB.fire('keydown', enterOn(blankId, 'communication'));
    ok(bApi.st().attempts[blankId].total === lockedTotalBefore + 1 && statSnapB() === lockedSnapBefore,
      '锁定后再点「检查答案」/按 Enter 不产生第二次判定（作答统计不变，Enter 只翻题）');
    let escPrevented = false;
    let escBlurred = 0;
    envB.fire('keydown', {
      key: 'Escape', preventDefault: () => { escPrevented = true; },
      target: {tagName: 'TEXTAREA', dataset: {note: String(blankId)}, blur: () => { escBlurred++; }},
    });
    ok(escPrevented && escBlurred === 1, '草稿输入框里按 Esc 退出聚焦（blur），把翻页快捷键交还给页面');
    bApi.next();
    bApi.prev();
    ok(bEls['#box'].querySelector('textarea[data-note]').readonly === false, '翻走再翻回来判题锁解除，输入框恢复可写');

    // ---- 桌面端自动聚焦 / 触屏不聚焦 ----
    const envDesk = createEnv({}, {window: {matchMedia: (q) => ({matches: /\(pointer: fine\)/.test(q), media: q})}});
    const dApi = envDesk.api;
    const dBlank = Object.assign({}, blankQ);
    dApi.BANK.splice(dApi.BANK.length - 1, 0, dBlank);
    const dPos = dApi.BANK.indexOf(dBlank);
    const dShort = dApi.BANK.find(q => q.type === 'short');
    const dShortPos = dApi.BANK.indexOf(dShort);
    const dGoto = (idx, domMode) => {
      dApi.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx,
        attempts: {}, wrong: {}, right: {}, done: {}, picks: {}, revealed: {}, notes: {}});
      dApi.syncControls();
      // 模板按 $('#mode').value 判定当前模式，所以聚焦断言要覆盖下拉框本身。
      envDesk.els['#mode'].value = domMode || 'quiz';
      envDesk.window.__v = null;
      dApi.render();
    };
    ok(envDesk.api.hasPhysicalKeyboard() === true, '桌面 env 判定为有实体键盘');
    dGoto(dShortPos);
    ok(envDesk.noteCalls.focus === 0, '换到简答题不自动聚焦（多行草稿不抢光标）');
    dGoto(dPos);
    ok(envDesk.noteCalls.focus === 1 && envDesk.noteStub.dataset.note === String(dApi.BANK[dPos].id),
      '桌面端换到填空题：自动聚焦草稿输入框一次');
    dApi.render();
    dApi.render();
    ok(envDesk.noteCalls.focus === 1, '同一题重复重绘不再抢焦点（正在输入的内容不被打断）');
    envDesk.document.activeElement = {tagName: 'INPUT'};
    dGoto(dShortPos);
    dGoto(dPos);
    ok(envDesk.noteCalls.focus === 1, '焦点在搜索框等 INPUT 里时不抢焦点');
    envDesk.document.activeElement = null;
    dGoto(dShortPos);
    dGoto(dPos);
    ok(envDesk.noteCalls.focus === 2, '离开搜索框后换到填空题重新聚焦');
    const focusBeforeMem = envDesk.noteCalls.focus;
    dGoto(dShortPos, 'mem');
    dGoto(dPos, 'mem');
    ok(envDesk.noteCalls.focus === focusBeforeMem, '背题模式换到填空题也不聚焦（该模式本来没有草稿框）');
    dGoto(dShortPos);
    dGoto(dPos);
    ok(envDesk.noteCalls.focus === focusBeforeMem + 1, '回到刷题模式后换到填空题重新聚焦');
    envDesk.fire('keydown', {key: 'Enter', target: {tagName: 'TEXTAREA', dataset: {note: String(dApi.BANK[dPos].id)}, value: 'communication'}});
    ok(envDesk.noteCalls.focus === focusBeforeMem + 1
      && envDesk.els['#box'].querySelector('textarea[data-note]').readonly === true,
      '判定后不再抢焦点，且输入框已只读');
    const envTouch = createEnv({}, {window: {matchMedia: (q) => ({matches: false, media: q})}});
    const tBlank = Object.assign({}, blankQ);
    envTouch.api.BANK.splice(envTouch.api.BANK.length - 1, 0, tBlank);
    const tPos = envTouch.api.BANK.indexOf(tBlank);
    envTouch.api.setState({mode: 'quiz', collection: 'all', types: [], kw: '', order: 'seq', idx: tPos,
      attempts: {}, wrong: {}, right: {}, done: {}, picks: {}, revealed: {}, notes: {}});
    envTouch.api.syncControls(); envTouch.api.render();
    ok(envTouch.api.hasPhysicalKeyboard() === false && envTouch.noteCalls.focus === 0,
      '触屏/窄屏不自动聚焦（避免软键盘弹起遮住题干）');

    gotoBlank({revealed: {}, attempts: {}, wrong: {}, right: {}, done: {}, notes: {}});
    const bGuardSnap = JSON.stringify(bApi.st());
    let bGuardPrevented = false;
    ['isComposing', 'shiftKey', 'ctrlKey', 'metaKey', 'altKey'].forEach(k => {
      envB.fire('keydown', enterOn(blankId, 'communication', {[k]: true, preventDefault: () => { bGuardPrevented = true; }}));
    });
    ok(JSON.stringify(bApi.st()) === bGuardSnap && !bGuardPrevented,
      '输入法组合键与 Shift/Ctrl/Meta/Alt + Enter 不判题也不拦截（保留换行与原生行为）');
    bEls['#mode'].value = 'mem';
    envB.fire('keydown', enterOn(blankId, 'communication'));
    bEls['#mode'].value = 'exam';
    envB.fire('keydown', enterOn(blankId, 'communication'));
    bEls['#mode'].value = 'quiz';
    ok(JSON.stringify(bApi.st()) === bGuardSnap, '背题/模考模式下填空输入框按 Enter 不判题');
    envB.fire('input', {target: noteTarget(blankId, '临时草稿')});
    ok(bApi.st().notes[blankId] === '临时草稿', '输入草稿写入状态');
    envB.fire('input', {target: noteTarget(blankId, '')});
    ok(!('99001' in bApi.st().notes) && !('99001' in (bSaved().notes || {})),
      '清空输入框后草稿从状态与本机存档一并移除');

    blankQ.answer = '';
    bApi.render();
    envB.fire('input', {target: noteTarget(blankId, '任意写法')});
    envB.fire('keydown', enterOn(blankId, '任意写法'));
    ok(bWin.__v && bWin.__v.ok === null && bApi.st().attempts[blankId] === undefined
      && bApi.st().revealed[blankId] === 1 && bEls['#box'].innerHTML.includes('⚠'),
      '参考答案为空时只揭示答案并提示，不计作答次数');
    blankQ.answer = 'communication/communicative';

    gotoB({idx: posShort, revealed: {}, attempts: {}, wrong: {}, right: {}, done: {}, notes: {}});
    ok(typeOf().id === shortQ.id && typeOf().type === 'short', '定位到简答题');
    let bShortPrevented = false;
    envB.fire('input', {target: noteTarget(shortQ.id, shortQ.answer)});
    envB.fire('keydown', enterOn(shortQ.id, shortQ.answer, {preventDefault: () => { bShortPrevented = true; }}));
    ok(!bShortPrevented && bApi.st().attempts[shortQ.id] === undefined
      && bApi.st().notes[shortQ.id] === shortQ.answer,
      '简答题输入框按 Enter 保留换行：不判题、只保存草稿');
    envB.fire('click', {target: {tagName: 'BUTTON', dataset: {a: 'reveal'}, closest: s => (s === '[data-a]' ? {dataset: {a: 'reveal'}} : null)}});
    ok(bEls['#box'].innerHTML.includes('data-ui="matchHint"')
      && bEls['#box'].innerHTML.includes('✔ 与参考答案匹配')
      && bEls['#box'].innerHTML.includes('仅供参考，请自行判断')
      && bApi.st().attempts[shortQ.id] === undefined && bApi.st().right[shortQ.id] === undefined,
      '简答显示答案后给出匹配提示但不记分，仍由自评按钮判定');
    envB.fire('click', {target: {tagName: 'BUTTON', dataset: {a: 'self-no'}, closest: s => (s === '[data-a]' ? {dataset: {a: 'self-no'}} : null)}});
    ok(bApi.st().attempts[shortQ.id].total === 1 && !!bApi.st().wrong[shortQ.id],
      '简答自评「我答错了」按手动自评计分');

    const recB = JSON.parse(bApi.buildRecordText());
    ok(recB.state.notes && recB.state.opts && 'answerMode' in recB.state.opts,
      '备份文本包含草稿与填空判定模式');
    gotoBlank({notes: {}});
    bEls['#cfgAnswerMode'].value = 'strict';
    bEls['#cfgAnswerMode'].onchange();
    envB.fire('input', {target: noteTarget(blankId, 'communication 草稿')});
    const backB = bApi.parseRecordText(bApi.buildRecordText());
    ok(!backB.error && backB.state.notes[blankId] === 'communication 草稿'
      && backB.state.opts.answerMode === 'strict', '备份导出/解析保留草稿与判定模式');
    const notesOnlyB = bApi.parseRecordText(JSON.stringify({state: {notes: {'7': '只有草稿'}}}));
    ok(!notesOnlyB.error && notesOnlyB.state.notes['7'] === '只有草稿', '仅含草稿的备份文本也能解析');
    const envB2 = createEnv(envB.store);
    ok(envB2.api.st().notes[blankId] === 'communication 草稿'
      && envB2.api.st().opts.answerMode === 'strict' && envB2.els['#cfgAnswerMode'].value === 'strict',
      '刷新后从本机存档恢复草稿与严格模式设置');
    ok(envB2.api.resetProgress(false) === true && Object.keys(envB2.api.st().notes).length === 0,
      '重新刷题（温和模式）清空草稿');
    ok(Object.keys(JSON.parse(envB2.store[bSaveKey()] || '{}').notes || {}).length === 0
      && envB2.api.st().opts.answerMode === 'strict',
      '重置后的空草稿与判定模式一起同步到本机存档');

    bApi.BANK.splice(bApi.BANK.indexOf(blankQ), 1);
    ok(bApi.BANK.indexOf(blankQ) === -1 && !bApi.BANK.some(q => q.id === blankId),
      '测试用的填空题已从题库移除，不影响其它断言');
  }

  console.log(fails ? `\n${fails} 项失败` : '\n全部通过');
  process.exit(fails ? 1 : 0);
})();
