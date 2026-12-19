/* ==========================================================================
 * 学习通（超星）日常作业 / 章节任务点 提取脚本
 * --------------------------------------------------------------------------
 * 用途：把「日常作业」里的单选题/多选题/判断题连答案一起抓下来，导出成 JSON，
 *       再由 期末考试\_工具\build_quiz.py 生成题库 Markdown + 刷题 HTML。
 *
 * 用法（不上传、不外发任何数据，全部在你自己的浏览器里完成）：
 *   1) 用 Chrome 登录学习通，打开课程，进入「作业」列表页
 *      （地址栏形如 mooc1.chaoxing.com/mooc2/work/list?...）
 *   2) F12 → Console（控制台）→ 若提示输入 allow pasting，先手打 allow pasting 回车
 *   3) 粘贴本文件全部内容并回车
 *   4) 执行：  __XXT.auto().then(r => console.log(r))
 *      完成后浏览器会自动下载  xxt-<课程名>-<时间戳>.json
 *   5) 章节页（课程 → 章节，地址含 studentcourse）再执行一次
 *      __XXT.grabHere('章节任务点'); __XXT.save();
 *
 * 只读脚本：只发 GET 请求、只读页面文本，不填表、不提交、不改任何作业状态。
 * ========================================================================== */
(function () {
  var VERSION = '1.0.0';
  var STORE_KEY = '__XXT_COLLECT__';

  // 采集结果放在 sessionStorage 之外（自定义全局），跨页面导航时靠下载落盘
  var store = (function () {
    try {
      var s = JSON.parse(sessionStorage.getItem(STORE_KEY) || '{}');
      if (s && typeof s === 'object' && s.pages) return s;
    } catch (e) {}
    return {
      version: VERSION,
      collectedAt: null,
      origin: location.origin,
      href: location.href,
      course: guessCourse(),
      pages: {},        // label -> { url, title, text, html, kind, workId }
      order: []
    };
  })();

  function persist() {
    try { sessionStorage.setItem(STORE_KEY, JSON.stringify(store)); } catch (e) {}
  }

  function guessCourse() {
    var m = location.href.match(/[?&](?:courseid|courseId)=([^&]+)/i);
    var c = location.href.match(/[?&](?:clazzid|classId)=([^&]+)/i);
    var p = location.href.match(/[?&]cpi=([^&]+)/i);
    var t = (document.title || '').replace(/\s*[-–—].*$/, '').trim();
    return {
      title: t,
      courseid: m ? decodeURIComponent(m[1]) : null,
      clazzid: c ? decodeURIComponent(c[1]) : null,
      cpi: p ? decodeURIComponent(p[1]) : null
    };
  }

  // ---------- 工具 ----------
  function absUrl(u) {
    if (!u) return null;
    u = u.replace(/&amp;/g, '&').replace(/\s+/g, '');
    try { return new URL(u, location.href).href; } catch (e) { return null; }
  }

  function sameOrigin(u) {
    try { return new URL(u, location.href).origin === location.origin; } catch (e) { return false; }
  }

  // 抓来的 HTML 转成「干净的可见文本」：去掉 script/style，折叠空白
  function htmlToText(html) {
    var doc = new DOMParser().parseFromString(html, 'text/html');
    ['script', 'style', 'noscript', 'svg', 'iframe'].forEach(function (tag) {
      var els = doc.querySelectorAll(tag);
      for (var i = 0; i < els.length; i++) els[i].remove();
    });
    var txt = (doc.body && doc.body.textContent) || '';
    return txt
      .replace(/\r/g, '')
      .split('\n')
      .map(function (l) { return l.replace(/[\t\f\v ]+/g, ' ').trim(); })
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
  }

  function pageTextFromDoc(doc) {
    var d = doc.cloneNode(true);
    ['script', 'style', 'noscript', 'svg', 'iframe'].forEach(function (tag) {
      var els = d.querySelectorAll(tag);
      for (var i = 0; i < els.length; i++) els[i].remove();
    });
    var txt = (d.body && d.body.textContent) || '';
    return txt
      .replace(/\r/g, '')
      .split('\n')
      .map(function (l) { return l.replace(/[\t\f\v ]+/g, ' ').trim(); })
      .join('\n')
      .replace(/\n{3,}/g, '\n\n');
  }

  function put(label, url, html, doc, kind, extra) {
    var text = doc ? pageTextFromDoc(doc) : htmlToText(html || '');
    var title = doc ? (doc.title || '') : '';
    store.pages[label] = {
      url: url,
      label: label,
      title: title,
      kind: kind || 'page',
      text: text,
      html: html || (doc ? '<!doctype html>\n' + doc.documentElement.outerHTML : ''),
      bytes: (html || '').length,
      capturedAt: new Date().toISOString()
    };
    Object.assign(store.pages[label], extra || {});
    if (store.order.indexOf(label) === -1) store.order.push(label);
    store.collectedAt = new Date().toISOString();
    persist();
    return store.pages[label];
  }

  function get(url, opts) {
    opts = opts || {};
    return fetch(url, {
      credentials: 'include',
      redirect: 'follow',
      headers: { 'X-Requested-With': 'XMLHttpRequest', 'Accept': 'text/html,*/*' }
    }).then(function (r) {
      if (!r.ok) throw new Error('HTTP ' + r.status + ' ' + r.url);
      return r.text().then(function (h) {
        return { url: r.url, html: h, doc: new DOMParser().parseFromString(h, 'text/html') };
      });
    }).then(function (res) {
      // 学习通风控时会 302 到 antispider / 需重新登录的页面
      if (/antispider|login|passport/i.test(res.url)) {
        console.warn('  ! 疑似被风控或跳转到登录页：', res.url);
      }
      if (opts.sleep) {
        return new Promise(function (ok) { setTimeout(function () { ok(res); }, opts.sleep); });
      }
      return res;
    });
  }

  // ---------- 1. 抓取当前「作业列表」页里的每一份作业 ----------
  function findWorkLinks(doc) {
    var found = [];
    var seen = {};
    function push(u, label, status) {
      u = absUrl(u);
      if (!u || !/work/i.test(u)) return;
      if (!/(workId|dowork|\/view|\/task|answerId)/i.test(u)) return;
      if (seen[u]) return;
      seen[u] = 1;
      found.push({ url: u, label: label, status: status });
    }
    // 常见形态：<li onclick="goTask(this)" data="...详情直链...">
    Array.prototype.forEach.call(doc.querySelectorAll('li,div,a,span,td'), function (el) {
      var d = el.getAttribute && el.getAttribute('data');
      if (d && /workId|dowork|\/view|\/task/i.test(d)) {
        var label = '';
        var t = el.querySelector && el.querySelector('.status_title, .tit, .name, h3, .work-name, .overTxt');
        label = (t ? t.textContent : el.textContent) || '';
        label = label.replace(/\s+/g, ' ').trim().slice(0, 60);
        var st = el.querySelector && el.querySelector('.status_name, .state, .tag, .flag');
        push(d, label, st ? st.textContent.trim() : '');
      }
    });
    // 兜底：所有 href
    Array.prototype.forEach.call(doc.querySelectorAll('a[href]'), function (a) {
      var label = (a.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 60);
      push(a.getAttribute('href'), label, '');
    });
    // 再兜底：整页 HTML 里出现的直链（有些是写在 onclick 字符串里的）
    var html = doc.documentElement.innerHTML;
    var re = /["']((?:https?:)?\/\/[^"']*?mooc[^"']*?work[^"']*?(?:workId|dowork|\/view|\/task)[^"']*?)["']/gi;
    var m;
    while ((m = re.exec(html))) push(m[1], '(内联链接)', '');
    return found;
  }

  async function auto(opts) {
    opts = opts || {};
    var sleep = opts.sleep == null ? 900 : opts.sleep;   // 学习通有 9010 反爬，别太快
    var maxWorks = opts.maxWorks || 40;

    console.log('%c[XXT] 课程：' + (store.course.title || document.title) + '  ' + location.href, 'color:#0a7');
    if (!sameOrigin(location.href)) {
      console.warn('[XXT] 请在 mooc1.chaoxing.com 的作业列表页运行，否则跨域抓不到详情。');
    }

    var cur = new DOMParser().parseFromString(document.documentElement.outerHTML, 'text/html');
    put('作业列表', location.href, null, cur, 'list');
    var links = findWorkLinks(cur);
    console.log('[XXT] 列表里找到 ' + links.length + ' 个作业/详情入口');
    links.slice(0, maxWorks).forEach(function (l, i) {
      console.log('   ' + (i + 1) + '. ' + (l.label || '(无标题)') + (l.status ? '  [' + l.status + ']' : '') + '\n      ' + l.url);
    });
    if (!links.length) {
      console.warn('[XXT] 没找到入口。请把当前页面 URL 贴给我，或改用：__XXT.grabHere("作业列表"); __XXT.save();');
      return { works: 0, pages: Object.keys(store.pages).length };
    }

    var ok = 0, skip = 0;
    for (var i = 0; i < links.length; i++) {
      var l = links[i];
      if (!sameOrigin(l.url)) { console.warn('  跳过跨域：', l.url); skip++; continue; }
      var wid = (l.url.match(/workId=([^&]+)/i) || [])[1] || (i + 1);
      var label = '作业-' + String(i + 1).padStart(2, '0') + '-' + wid;
      try {
        var r = await get(l.url, { sleep: sleep });
        // 详情页可能是 task 页（列出「查看/复习」按钮），再往里挖一层 view 链接
        var inner = findWorkLinks(r.doc).filter(function (x) { return x.url !== l.url; });
        put(label, r.url, r.html, r.doc, 'work', { listLabel: l.label, workId: wid });
        if (opts.deep !== false) {
          for (var j = 0; j < Math.min(inner.length, 6); j++) {
            var il = inner[j];
            if (!sameOrigin(il.url)) continue;
            try {
              var r2 = await get(il.url, { sleep: sleep });
              var kind = /review|view|wrong|分析/i.test(il.url) ? 'review' : 'work2';
              put(label + '-视图' + (j + 1), r2.url, r2.html, r2.doc, kind, { workId: wid });
            } catch (e2) { console.warn('  子页面失败', il.url, e2.message); }
          }
        }
        ok++;
        console.log('  ✓ ' + label);
      } catch (e) {
        console.warn('  ✗ ' + l.url + ' → ' + e.message);
        put(label, l.url, '<!-- 抓取失败: ' + e.message + ' -->', null, 'error', { listLabel: l.label });
      }
    }
    console.log('[XXT] 完成：成功 ' + ok + '，跳过 ' + skip + '，共 ' + Object.keys(store.pages).length + ' 个页面');
    console.log('[XXT] 现在执行  __XXT.save()  下载 JSON');
    return { works: ok, pages: Object.keys(store.pages).length };
  }

  // ---------- 2. 手动把「当前这一页」存进来（任何页面都能用） ----------
  function grabHere(label) {
    var n = Object.keys(store.pages).length + 1;
    var lab = label || ('页面-' + String(n).padStart(2, '0') + '-' + (document.title || '').slice(0, 20));
    put(lab, location.href, document.documentElement.outerHTML, document, 'manual');
    console.log('[XXT] 已记录：' + lab + ' （累计 ' + Object.keys(store.pages).length + ' 页）');
    return lab;
  }

  // ---------- 3. 下载 ----------
  function save(filename) {
    store.collectedAt = new Date().toISOString();
    store.href = location.href;
    store.course = guessCourse();
    var name = filename || ('xxt-' + (store.course.title || 'course').replace(/[\\/:*?"<>|\s]+/g, '_')
      + '-' + new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12) + '.json');
    var blob = new Blob([JSON.stringify(store)], { type: 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.appendChild(a);
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 4000);
    var bytes = 0;
    Object.keys(store.pages).forEach(function (k) { bytes += store.pages[k].text.length + store.pages[k].html.length; });
    console.log('[XXT] 已触发下载 ' + name + '（' + Object.keys(store.pages).length + ' 页，约 '
      + Math.round(bytes / 1024) + ' KB）。把该文件放到  期末考试\\题目\\大数据分析\\数据\\  下，然后告诉我。');
    return name;
  }

  function state() {
    var rows = store.order.map(function (k) {
      var p = store.pages[k];
      return [k, p.kind, (p.text || '').length, /正确答案|我的答案/.test(p.text || '') ? '有答案' : '-', (p.url || '').slice(0, 90)];
    });
    console.table(rows);
    return rows.length;
  }

  window.__XXT = {
    version: VERSION,
    store: store,
    auto: auto,
    grabHere: grabHere,
    save: save,
    state: state,
    reset: function () { store.pages = {}; store.order = []; persist(); console.log('[XXT] 已清空'); },
    help: function () {
      console.log([
        '常用：',
        '  __XXT.auto()                在「作业列表」页运行，自动抓取列表里每份作业（含答案视图）',
        '  __XXT.auto({maxWorks:3})    先试 3 份，验证效果',
        '  __XXT.grabHere("章节任务点")  在「课程 → 章节」页运行，记录当前页',
        '  __XXT.state()               看看已经抓到了什么',
        '  __XXT.save()                下载 JSON 文件',
        '',
        '抓取顺序建议：作业列表页 __XXT.auto() → 章节页 __XXT.grabHere("章节任务点") → __XXT.save()'
      ].join('\n'));
    }
  };
  console.log('%c[XXT] 已加载 v' + VERSION + '，输入  __XXT.help()  查看用法', 'color:#0a7;font-weight:bold');
  if (Object.keys(store.pages).length) {
    console.log('[XXT] 恢复上次采集：' + Object.keys(store.pages).length + ' 页');
  }
})();


/* ==== 一键：粘贴即自动抓取作业列表里的全部作业（含复习/答案视图）==== */
__XXT.auto({ deep: true, sleep: 700, maxWorks: 30 }).then(function (r) { console.log('[XXT] auto 返回 ', r, ' ；接着执行  __XXT.save("大数据分析")  下载'); });
