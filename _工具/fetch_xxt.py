# -*- coding: utf-8 -*-
"""
fetch_xxt.py —— 学习通「服务端接口」抓取器（脚本方式，不用手动点 F12）。

两种用法
--------------------------------------------------------------------
A) 纯命令行（需要你的登录 Cookie，脚本会引导你取）
    python fetch_xxt.py                          # 交互式：先要 courseid/clazzid/cpi + Cookie
    python fetch_xxt.py --cookie-file cookie.txt --course 课程ID --clazz 班ID --cpi 123

B) 从浏览器直接接管（推荐，最省事）
    在浏览器里打开学习通「作业列表」页 → F12 Console → 运行
        __XXT_EXPORT = true
    然后再跑本脚本，它会提示你把 Console 里打印出来的 JSON 复制回来。
    （这一步 提取学习通作业.js 已经能做，见 同目录 README.md）

为什么默认不直接带 Cookie 跑：
  学习通有 9010 风控，脚本请求过快/UA 不对会被踢出，所以本脚本默认
  每请求 sleep 0.9s，并且只在 mooc1.chaoxing.com 域内活动。

输出：  ..\..\期末考试\题目\大数据分析\数据\大数据_题库.json  （交给 build_quiz.py 解析）
依赖：  标准库 urllib（bundled python 自带）
"""
import argparse
import json
import os
import re
import sys
import time
import urllib.parse
import urllib.request

UA = ('Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 '
      '(KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36')
HERE = os.path.dirname(os.path.abspath(__file__))


def get(url, cookie, referer=None, sleep=0.9):
    req = urllib.request.Request(url, headers={
        'User-Agent': UA,
        'Cookie': cookie,
        'Referer': referer or 'https://i.chaoxing.com/base',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
        'Accept-Language': 'zh-CN,zh;q=0.9',
    })
    time.sleep(sleep)
    with urllib.request.urlopen(req, timeout=30) as r:
        body = r.read().decode('utf-8', 'ignore')
    if '9010' in body[:400] or ' antispider' in body.lower()[:400]:
        raise RuntimeError(f'被风控拦截(9010)：{url}\n请放慢速度或重新登录后再试。')
    return body


def hidden(html, *ids):
    out = {}
    for i in ids:
        m = re.search(r'id="%s"\s+type="hidden"\s+value="([^"]*)"' % i, html) or \
            re.search(r'value="([^"]*)"\s+type="hidden"\s+id="%s"' % i, html) or \
            re.search(r'id="%s"[^>]*value="([^"]*)"' % i, html)
        out[i] = m.group(1) if m else ''
    return out


def cookie_from_browser_hint():
    print(r'''
如何拿到学习通的 Cookie（30 秒）：
  1. 浏览器里保持已登录学习通（i.chaoxing.com 能看到课程）。
  2. F12 → Network(网络) → 随便点一个 mooc 开头的请求。
  3. 在 Request Headers 里找到 `Cookie:` 整行，复制它的值。
  4. 粘贴到这里（粘贴后回车，再空一行回车结束）。
     或者存成 cookie.txt 放在本目录，然后加 --cookie-file cookie.txt
注：Cookie 等于登录凭证，不要发给别人、不要提交进 git。
''')
    lines = []
    while True:
        try:
            l = input()
        except EOFError:
            break
        if not l.strip():
            break
        lines.append(l.strip())
    return ' '.join(lines)


def find_course_ids(cookie):
    """从课程列表页里把 courseid/clazzid/cpi 找出来。"""
    html = get('https://mooc2-ans.chaoxing.com/mooc2-ans/visit/courselistdata?courseType=1',
               cookie, 'https://i.chaoxing.com/base')
    rows = re.findall(r'courseid=([\w\-]+).*?clazzid=([\w\-]+)(?:.*?cpi=(\d+))?', html, re.S)
    titles = re.findall(r'<a[^>]*href="[^"]*courseid=([\w\-]+)[^"]*"[^>]*>([^<]{2,40})</a>', html)
    if not rows:
        # 有的账号是 ajax 列表，直接试 /mycourse/studentcourse 或者让用户手动给
        print('没能在课程列表里解析出 ID。请手动从学习通课程网页地址栏复制：')
        print('  https://mooc1.chaoxing.com/visit/stucoursemiddle?courseid=XXX&clazzid=YYY&cpi=ZZZ')
        return []
    seen, out = set(), []
    for cid, kid, cpi in rows:
        if cid in seen:
            continue
        seen.add(cid)
        t = dict(titles).get(cid, '')
        out.append({'courseid': cid, 'clazzid': kid, 'cpi': cpi, 'title': t})
    return out


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--cookie', default='')
    ap.add_argument('--cookie-file', default='cookie.txt')
    ap.add_argument('--course', default='')
    ap.add_argument('--clazz', default='')
    ap.add_argument('--cpi', default='')
    ap.add_argument('--out', default=os.path.join(HERE, '..', '大数据分析', '学习通原始数据.json'))
    ap.add_argument('--deep', action='store_true', help='每份作业再多抓一层“查看/复习”页')
    a = ap.parse_args()

    cookie = a.cookie
    if not cookie and os.path.exists(a.cookie_file):
        cookie = open(a.cookie_file, encoding='utf-8').read().strip()
    if not cookie:
        cookie = cookie_from_browser_hint()
    if len(cookie) < 40:
        print('Cookie 太短，应该不对。退出。')
        return 1

    course, clazz, cpi = a.course, a.clazz, a.cpi
    if not (course and clazz):
        cs = find_course_ids(cookie)
        if cs:
            print('\n在你的账号里找到这些课程：')
            for i, c in enumerate(cs, 1):
                print(f"  {i}. {c['title'] or '(无标题)'}  courseid={c['courseid']} clazzid={c['clazzid']} cpi={c['cpi']}")
            k = input('选哪一门？输入序号：').strip()
            if k.isdigit() and int(k) <= len(cs):
                c = cs[int(k) - 1]
                course, clazz, cpi = c['courseid'], c['clazzid'], c['cpi'] or cpi
        if not course:
            print('没有课程 ID，无法继续。')
            return 1

    print(f'\n课程 courseid={course} clazzid={clazz} cpi={cpi}')
    base = 'https://mooc1.chaoxing.com'
    mid_url = (f'{base}/visit/stucoursemiddle?courseid={course}&clazzid={clazz}'
               f'&cpi={cpi}&ismooc2=1&v=2')
    html = get(mid_url, cookie)
    enc = hidden(html, 'enc', 'openc', 'oldenc', 'workEnc', 'examEnc')
    print('  middle 页拿到:', {k: (v[:12] + '…') if v else '(空)' for k, v in enc.items()})

    ms = int(time.time() * 1000)
    wl = (f'{base}/mooc2/work/list?courseId={course}&classId={clazz}&cpi={cpi}&ut=s'
          f"&openc={enc['openc']}&enc={enc['workEnc'] or enc['enc']}&t={ms}&isdisplaytable=2")
    html = get(wl, cookie, mid_url)
    open(os.path.join(HERE, '_worklist.html'), 'w', encoding='utf-8').write(html)

    # 作业条目： <li ... data="详情直链">  或  onclick="goTask(this)"
    items = re.findall(r'<li[^>]*\bdata="([^"]+)"[^>]*>(.*?)</li>', html, re.S)
    works = []
    for url, inner in items:
        t = clean_tag(inner)
        if '作业' in t or 'work' in url:
            works.append({'label': t[:60], 'url': html_unescape(url)})
    if not works:
        for m in re.finditer(r'href="([^"]*(?:mooc2-ans/work|mooc/work|work/detail)[^"]*)"', html):
            works.append({'label': m.group(1)[-40:], 'url': html_unescape(m.group(1))})
    print(f'  作业列表解析到 {len(works)} 条（原始 HTML 已存 _worklist.html，可人工核对）')

    pages = {}
    for i, w in enumerate(works, 1):
        u = w['url'] if w['url'].startswith('http') else base + w['url']
        try:
            h = get(u, cookie, wl)
        except Exception as e:
            print(f'  [{i}] {w["label"]} 抓取失败: {e}')
            continue
        label = f'作业-{i:02d}-{re.sub(r"[^0-9]", "", u)[-10:] or "x"}'
        pages[label] = {'url': u, 'kind': 'page', 'title': w['label'], 'html': h,
                        'text': html_to_text(h)}
        print(f'  [{i}] {w["label"][:40]}  {len(h)} 字节')
        if a.deep:
            for m in list(re.finditer(r'href="([^"]*(?:review|doAction|work/task|selectQuestionTask)[^"]*)"', h))[:6]:
                du = html_unescape(m.group(1))
                du = du if du.startswith('http') else base + du
                try:
                    dh = get(du, cookie, u)
                except Exception as e:
                    print(f'      子页失败 {e}')
                    continue
                dl = f'{label}-{len(pages)}'
                pages[dl] = {'url': du, 'kind': 'review', 'title': re.search(r'<title>(.*?)</title>', dh, re.S).group(1).strip()[:60] if '<title>' in dh else dl,
                             'html': dh, 'text': html_to_text(dh)}
                print(f'      子页 {du[:80]}…  {len(dh)} 字节')

    out = os.path.abspath(a.out)
    os.makedirs(os.path.dirname(out), exist_ok=True)
    json.dump({'version': 'fetch_xxt.py/1.0', 'course': {'courseid': course, 'title': ''},
               'pages': pages}, open(out, 'w', encoding='utf-8'), ensure_ascii=False)
    n = sum(len(re.findall(r'正确答案|我的答案', v['text'])) for v in pages.values())
    print(f'\n已写出 {out}\n共 {len(pages)} 页，答案标记 {n} 处。')
    print('下一步： python build_quiz.py --dir ..\\题目\\大数据分析')


def html_unescape(s):
    import html as H
    return H.unescape(s)


def clean_tag(s):
    return re.sub(r'\s+', ' ', re.sub(r'<[^>]+>', ' ', s)).strip()


def html_to_text(h):
    h = re.sub(r'(?is)<(script|style|noscript|svg|iframe)[^>]*>.*?</\1>', ' ', h)
    h = re.sub(r'(?i)<br\s*/?>', '\n', h)
    h = re.sub(r'(?i)</(p|div|li|tr|h\d)>', '\n', h)
    h = clean_tag(h)
    return '\n'.join(x.strip() for x in h.split('\n') if x.strip())


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
