#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
build_quiz.py —— 把 学习通导出的 JSON 变成「可刷题」的题库。

输入：  ..\..\期末考试\题目\大数据分析\数据\*.json     （由 提取学习通作业.js 在浏览器里导出）
输出（都在 期末考试\题目\<科目>\ 目录下）：
    数据\questions.json          规范化题库（含出现次数、答案来源）
    01-单选题题库.md
    02-多选题题库.md
    03-判断题题库.md
    04-主观题与其他.md
    刷题.html                    双击即用：顺序背题 / 随机刷题 / 全真模考 / 错题本

用法：
    python build_quiz.py                      # 默认处理 ../题目/大数据分析/数据
    python build_quiz.py --dir ../题目/数字营销     # 换一门课
    python build_quiz.py --dump-sample        # 只打印解析样本，先调试解析规则

依赖：标准库 only。
"""
import argparse
import json
import os
import re
import sys
import html as html_mod
from collections import Counter, defaultdict

from quiz_html_parser import parse_page_html

HERE = os.path.dirname(os.path.abspath(__file__))

# ---------------------------------------------------------------- 题型定义
TYPE_CANON = {
    '单选题': 'single', '单选': 'single', '单项选择题': 'single',
    '多选题': 'multi', '多选': 'multi', '多项选择题': 'multi', '不定项选择题': 'multi', '不定项选择': 'multi',
    '判断题': 'judge', '判断': 'judge', '判断题（对错题）': 'judge', '对错判断题': 'judge',
    '填空题': 'blank', '填空': 'blank', '客观填空': 'blank',
    '简答题': 'short', '简答': 'short', '论述题': 'short', '名词解释': 'short',
    '阅读程序题': 'code', '程序阅读题': 'code', '阅读程序写结果': 'code', '编程题': 'code',
    '综合题': 'compound', '组合题': 'compound', '连线题': 'match',
}
TYPE_CN = {'single': '单选题', 'multi': '多选题', 'judge': '判断题', 'blank': '填空题',
           'short': '简答题', 'code': '阅读程序题', 'compound': '综合题', 'match': '连线题',
           'unknown': '其他题型'}
TYPE_ORDER = {'blank': 0, 'judge': 1, 'multi': 2, 'short': 3, 'single': 4}
RAW_TYPE_BY_TYPE = {
    'single': '单选题', 'multi': '多选题', 'judge': '判断题', 'blank': '填空题',
    'short': '简答题', 'code': '阅读程序题', 'compound': '综合题', 'match': '连线题',
}
MANUAL_FILE = '_人工校对.json'
AUTHORED_FILE = '_自编题.json'
REGISTRY_FILE = '_科目索引.json'
ANSWER_PRIORITY = {'原页无答案': 0, '我的答案': 1, '人工校对': 2, '正确答案': 3}
API_BASE_URL = 'https://api.774822.xyz/api/cloud'

# 题干起点：`1、` `第1题` `(1)` `1.` 之后往往紧跟题型标记
RE_QSTART = re.compile(
    r'^\s*(?:'
    r'第\s*(?P<n1>\d+)\s*题'
    r'|[（(]?\s*(?P<n2>\d+)\s*[)）.、．]'
    r')\s*(?P<tail>.*)$'
)
RE_TYPE = re.compile(r'[【\[(（]?\s*(单选题?|多选题?|不定项选择题?|判断题?|对错题|填空题?|简答题?|论述题?|名词解释|阅读程序题?|程序阅读题?|编程题|综合题|组合题|连线题)\s*[】\])）]?')
RE_OPT = re.compile(r'^\s*([A-J])\s*[、.．:：)）]\s*(?P<body>\S.*)$')
RE_OPT_ALONE = re.compile(r'^\s*([A-J])\s*[、.．:：)）]?\s*$')
RE_INLINE_OPTS = re.compile(r'(?=(?:^|\s)[A-J]\s*[、.．:：])')
RE_ANSWER = re.compile(r'(答案解析|我的答案|学生答案|作答(?!时间|记录)|正确答案|参考答案|标准答案|答案)\s*[:：]?')
RE_SCORE = re.compile(r'得\s*分\s*[:：]?\s*(?P<s>-?\d+(?:\.\d+)?)')

# 只有「看起来像题目页」的页面才解析，避免把章节目录当成题目
RE_QPAGE = re.compile(r'(单选题|多选题|判断题|填空题|简答题|论述题|我的答案|正确答案|参考答案|试题|题（|题\()')
RE_QPAGE = re.compile(r'(单选题?|多选题?|判断题?|填空题?|简答题?|论述题?|我的答案|正确答案|参考答案|试题|TiMu|perQuest|qtTitle)')
SKIP_LABEL = re.compile(r'章节|目录|任务点|列表|公告|讨论|资料|成绩|考试安排|interaction|courselist', re.I)

NOISE_PAT = re.compile(
    r'^(保存|提交|上一题|下一题|答题卡|返回|确定|取消|重新作答|开始考试|交卷|'
    r'作业详情|试卷：|总分|计时| logout|个人中心|课程|首页|通知|消息|云盘|'
    r'请完成|以下|第\s*\d+\s*页|\d+\s*/\s*\d+|展开|收起|更多|下载|编辑|评论|回复)$',
    re.I)


def clean(s):
    if s is None:
        return ''
    s = html_mod.unescape(str(s))
    s = s.replace('\u00a0', ' ').replace('\u3000', ' ').replace('\ufeff', '')
    return re.sub(r'[ \t]+', ' ', s).strip()


# 只识别学习通富文本里常见的 HTML 标签，避免把代码中的 `<`、`>` 比较符当成标签删掉。
HTML_BLOCK_TAGS = {
    'p', 'div', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'table', 'thead', 'tbody', 'tfoot',
    'tr', 'td', 'th', 'caption', 'blockquote', 'pre', 'hr', 'section', 'article', 'header',
    'footer', 'figure', 'figcaption', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'iframe',
}
HTML_INLINE_NO_ATTR = {
    'b', 'strong', 'i', 'em', 'u', 's', 'del', 'ins', 'sup', 'sub', 'code', 'small',
    'big', 'mark', 'q', 'cite', 'abbr', 'time', 'rt', 'rp',
}
HTML_TAGS = HTML_BLOCK_TAGS | HTML_INLINE_NO_ATTR | {
    'br', 'span', 'a', 'img', 'font', 'center', 'label', 'wbr', 'meta', 'link',
}
RE_HTML_TAG = re.compile(r'<\s*(/?)\s*([A-Za-z][A-Za-z0-9]*)\b([^<>]*)>', re.S)
RE_HTML_ATTRS = re.compile(
    r'(?:[A-Za-z_:][-A-Za-z0-9_:.]*(?:\s*=\s*(?:"[^"]*"|\'[^\']*\'|[^\s"\'=<>`]+))?)'
    r'(?:\s+[A-Za-z_:][-A-Za-z0-9_:.]*(?:\s*=\s*(?:"[^"]*"|\'[^\']*\'|[^\s"\'=<>`]+))?)*'
)
RE_HTML_IFRAME = re.compile(r'<iframe\b[^>]*>', re.I)


def _iframe_attachment_text(tag):
    """从学习通附件 iframe 的 filename 属性提取可读附件名。"""
    m = re.search(r'\bfilename\s*=\s*(?:"([^"]*)"|\'([^\']*)\'|([^\s>]+))', tag, re.I)
    if not m:
        return ''
    raw = next((g for g in m.groups() if g is not None), '')
    name = clean(html_mod.unescape(raw))
    return f'附件：{name}' if name else ''


def _html_tag_to_text(match):
    """白名单标签转成换行或空串；不像合法 HTML 的 `<...>` 原样保留。"""
    closing, name, attrs = match.groups()
    lname = name.lower()
    if lname not in HTML_TAGS:
        return match.group(0)
    attr_body = attrs.strip()
    if attr_body.endswith('/'):
        attr_body = attr_body[:-1].strip()
    if attr_body:
        # 粗体/斜体等单字母标签若带任意文本属性，很可能其实是代码里的比较表达式。
        if lname in HTML_INLINE_NO_ATTR or not RE_HTML_ATTRS.fullmatch(attr_body):
            return match.group(0)
    if lname == 'br' or lname in HTML_BLOCK_TAGS:
        return '\n'
    return ''


def html_to_text(s):
    """把原始富文本清洗成纯文本：保留代码比较符、去除脚本样式与空段落。"""
    if s is None:
        return ''
    s = str(s)
    s = re.sub(r'<!--.*?-->', '', s, flags=re.S)
    # 脚本/样式/矢量图整块移除，避免把内部 CSS/JS 当成题干。
    s = re.sub(r'<(script|style|svg|noscript)\b[^>]*>.*?</\1\s*>', '', s, flags=re.I | re.S)
    s = re.sub(r'</?(?:script|style|svg|noscript)\b[^>]*>', '', s, flags=re.I)
    s = RE_HTML_IFRAME.sub(lambda m: '\n' + _iframe_attachment_text(m.group(0)) + '\n', s)
    s = re.sub(r'</iframe\s*>', '\n', s, flags=re.I)
    s = RE_HTML_TAG.sub(_html_tag_to_text, s)
    s = html_mod.unescape(s)
    s = s.replace('\r\n', '\n').replace('\r', '\n')
    lines = []
    for line in s.split('\n'):
        line = line.replace('\u00a0', ' ').replace('\u3000', ' ').replace('\ufeff', '')
        line = line.replace('\t', '    ').rstrip()
        # 保留行首缩进供代码答案使用；纯空白行（HTML 排版换行）直接跳过。
        if line.strip():
            lines.append(line)
    return '\n'.join(lines)


def plain_text(s):
    """按字段使用的纯文本规范化：HTML 清洗后折叠空行。"""
    return html_to_text(s)


def plain_question(q):
    """返回一份去掉富文本标签的题目副本，供写入刷题页的 JSON 数据。"""
    out = dict(q)
    for key in ('stem', 'answer', 'myAnswer', 'correctAnswer', 'explain'):
        if key in out and out[key] is not None:
            out[key] = plain_text(out[key])
    if isinstance(out.get('options'), list):
        out['options'] = [dict(o, text=plain_text(o.get('text') or '')) for o in out['options']]
    return out


def norm_stem(s):
    """归一化题干，用于去重/统计出现次数。"""
    s = plain_text(s).lower()
    s = re.sub(r'^\s*(?:第\s*)?\d+\s*[题)）.、．]?\s*', '', s)
    s = re.sub(r'[【\[(（]?\s*(单选题?|多选题?|判断题?|填空题?|简答题?|不定项选择题?)\s*[】\])）]?', '', s)
    s = re.sub(r'[\s，。、；：！？“”"\'’‘（）()\[\]【】·…—\-_*#]+', '', s)
    return s[:120]


def split_inline_options(line):
    """把 `A、xx B、yy C、zz` 这种写在同一行的选项拆开。"""
    parts = RE_INLINE_OPTS.split(clean(line))
    out = []
    for p in parts:
        p = clean(p)
        m = RE_OPT.match(p)
        if m:
            out.append((m.group(1), clean(m.group('body'))))
    return out


def merge_vertical_options(lines):
    """学习通有些作业把选项写成两行：`A` 换行 `plot()`。合并成 `A、plot()`。"""
    out, i, n = [], 0, len(lines)
    while i < n:
        ln = lines[i]
        m = RE_OPT_ALONE.match(ln)
        if m and i + 1 < n:
            nxt = lines[i + 1]
            if (nxt and not RE_ANSWER.match(nxt) and not RE_QSTART.match(nxt)
                    and not RE_OPT_ALONE.match(nxt) and not RE_TYPE.match(nxt)
                    and len(nxt) <= 120):
                out.append(m.group(1) + '、' + nxt)
                i += 2
                continue
        out.append(ln)
        i += 1
    return out


def parse_text(text, source=''):
    """从「页面可见文本」里切出一道道题。返回 list[dict]。"""
    lines = [l for l in (clean(x) for x in (text or '').split('\n')) if l]
    lines = merge_vertical_options(lines)
    # 1) 定位题号锚点
    anchors = []
    for i, ln in enumerate(lines):
        if NOISE_PAT.match(ln):
            continue
        m = RE_QSTART.match(ln)
        if not m:
            continue
        n = int(m.group('n1') or m.group('n2'))
        if n > 300:
            continue
        tail = clean(m.group('tail'))
        has_type = bool(RE_TYPE.search(tail[:40]))
        head = 0
        # 「(1) xxx」这类是填空题的空号答案行，不是新题号
        if not has_type and m.group('n1') is None and re.match(r'^\s*[（(]', ln):
            nx = lines[i + 1] if i + 1 < len(lines) else ''
            if not (RE_TYPE.match(nx) or RE_TYPE.search(nx[:40])):
                continue
        if not tail:
            # 题号独占一行，题型标记（甚至题干）写在后面一两行
            mk = lines[i + 1] if i + 1 < len(lines) else ''
            if RE_TYPE.match(mk) or RE_TYPE.search(mk[:40]):
                head, tail, has_type = 1, mk, True
                nxt = lines[i + 2] if i + 2 < len(lines) else ''
                if (nxt and not RE_TYPE.search(nxt[:40]) and not RE_QSTART.match(nxt)
                        and not RE_OPT_ALONE.match(nxt) and not RE_ANSWER.match(nxt)
                        and len(nxt) <= 120):
                    head, tail = 2, mk + ' ' + nxt
        # 有题型标记，或这行本身就够长（是题干），才算锚点
        if has_type or len(tail) >= 8:
            anchors.append((i, n, tail, has_type, head))
    if not anchors:
        return []

    results = []
    for k, (i, n, tail, has_type, head) in enumerate(anchors):
        end = anchors[k + 1][0] if k + 1 < len(anchors) else len(lines)
        block = lines[i + head:end]
        # 块太长说明吞掉了页面尾部，截断
        block = block[:160]
        if not block:
            continue
        body_first = tail or clean(block[0])
        tm = RE_TYPE.search(body_first[:60])
        tstr = tm.group(1) if tm else ''
        qtype = TYPE_CANON.get(re.sub(r'（对错题）', '', tstr), None)
        stem = RE_TYPE.sub('', body_first, count=1)
        stem = re.sub(r'^\s*[:：、.．)）-]+\s*', '', stem)

        opts, answers, scores = [], [], []
        blines = list(block if head else block[1:])
        expl = ''
        for bi, ln in enumerate(blines):
            m = RE_OPT.match(ln)
            if m and len(opts) < 12:
                inline = split_inline_options(ln)
                if len(inline) >= 2:
                    opts.extend(inline)          # A、x B、y C、z 写在一行
                else:
                    opts.append((m.group(1), clean(m.group('body'))))
                continue
            if len(opts) == 0 and not qtype:
                sub = RE_INLINE_OPTS.split(ln)
                inline = split_inline_options(ln)
                if len(inline) >= 2 and ln[0] not in 'ABCDEF' and not RE_ANSWER.search(ln):
                    opts.extend(inline)
                    continue
                if len(sub) >= 3 and RE_OPT.match(clean(sub[0]) or 'x'):
                    opts.extend(split_inline_options(ln))
                    continue
                # 选项写在多行但每行没字母前缀：按长度累积为 A/B/C/D
                if len(opts) == 0 and 1 < len(ln) <= 60 and not RE_ANSWER.search(ln) and not NOISE_PAT.match(ln) and not RE_TYPE.search(ln):
                    if len(stem) > 0 and k >= 0:
                        opts.append((chr(ord('A') + len(opts)), ln))
                    continue
            if len(ln) < 90:
                for am in RE_ANSWER.finditer(ln):
                    v = ln[am.end():]
                    nxt = RE_ANSWER.search(v)
                    if nxt:
                        v = v[:nxt.start()]
                    v = re.split(r'(得分|批改|老师|智能分析|本题得分)', v)[0]
                    v = clean(v)
                    if not v:
                        # 答案写在下一行：`正确答案：` 换行 `(1) c=dict(zip(a,b))`
                        for back in blines[bi + 1:bi + 4]:
                            b0 = clean(back)
                            if not b0:
                                continue
                            if (RE_ANSWER.match(b0) or NOISE_PAT.match(b0)
                                    or re.fullmatch(r'\d+(?:\.\d+)?\s*分?', b0)
                                    or re.fullmatch(r'[（(]\d+[)）]', b0)):
                                break
                            v = re.sub(r'^[（(]\d+[)）]\s*', '', b0)
                            break
                        v = clean(v)
                    if v:
                        lab = clean(am.group(1))
                        if lab == '答案解析':
                            v = re.sub(r'^解析\s*[:：]\s*', '', v)
                            if v and not expl:
                                expl = v
                        else:
                            answers.append((lab, v))
                sm = RE_SCORE.search(ln)
                if sm:
                    scores.append(sm.group('s'))
                continue
            # 学习通把「我的答案/正确答案」的长答案值（多选写成 `:选项1; 选项2; ...`）再次输出成正文行：
            # 这类行以冒号开头或与已记录的答案值重复，混进题干会吞并选项/造成段落重复，直接丢弃。
            if re.match(r'^\s*[:：]', ln):
                continue
            if len(ln) >= 40 and any(v and (ln == v or ln.startswith(v) or v.startswith(ln)) for _, v in answers):
                continue
            stem += '\n' + ln

        # 题干里其实混了选项（一行写完）
        if not opts:
            opts = split_inline_options(stem)
            if opts:
                stem = clean(RE_INLINE_OPTS.split(stem)[0])
                stem = re.sub(r'^\d+\s*[、.．)）]\s*', '', stem)

        # 题型兜底
        if not qtype:
            if re.match(r'^\s*(判断|对|错|T|F)\s*$', ' '.join(v for _, v in opts), re.I) and len(opts) == 2:
                qtype = 'judge'
            elif opts:
                qtype = 'single'
            else:
                qtype = 'short'
        if qtype == 'judge' and not opts:
            opts = [('A', '正确'), ('B', '错误')]

        # 答案
        correct, mine = None, None
        for label, v in answers:
            v = re.sub(r'[\s]*$', '', v)
            v = re.split(r'(得分|批改|老师|智能分析|$)', v)[0].strip()
            if not v:
                continue
            if label in ('正确答案', '参考答案', '标准答案'):
                correct = v
            elif label in ('我的答案', '学生答案', '作答'):
                mine = v
            elif correct is None and mine is None:
                mine = v
        answer = correct or mine
        asrc = ('正确答案' if correct else ('我的答案' if mine else '未标注'))

        # 题目各字段统一走纯文本规范化：清理原始 HTML/实体并去掉 iframe 空段落。
        correct = plain_text(correct) if correct else ''
        mine = plain_text(mine) if mine else ''
        answer = correct or mine
        expl = plain_text(expl)
        opts = [(a, plain_text(b)) for a, b in opts]

        # 规范化答案字母
        letters = ''
        if answer and qtype in ('single', 'multi', 'judge'):
            letters = ''.join(sorted(set(re.findall(r'[A-J]', answer.upper()))))
            if qtype == 'judge' and not letters:
                if re.search(r'(对|正确|√|T|true|是)', answer, re.I):
                    letters = 'A'
                elif re.search(r'(错|错误|×|X|F|false|否)', answer, re.I):
                    letters = 'B'
            if letters and len(letters) > 1 and qtype == 'single':
                letters = letters[0]

        stem = plain_text(stem)
        if len(stem) < 4:
            continue
        results.append({
            'number': n,
            'type': qtype,
            'stem': stem,
            'options': [{'key': a, 'text': b} for a, b in opts],
            'answer': answer or '',
            'answerLetters': letters,
            'answerSource': asrc,
            'myAnswer': mine or '',
            'correctAnswer': correct or '',
            'score': scores[-1] if scores else '',
            'explain': expl,
            'source': source,
            'key': norm_stem(stem),
        })
    return results


def load_pages(data_dir):
    pages = []
    for fn in sorted(os.listdir(data_dir)):
        if not fn.lower().endswith('.json'):
            continue
        path = os.path.join(data_dir, fn)
        try:
            with open(path, encoding='utf-8-sig') as f:
                obj = json.load(f)
        except Exception as e:
            print(f'  跳过 {fn}: {e}')
            continue
        if not isinstance(obj, dict) or 'pages' not in obj:
            continue  # 不是浏览器导出的原始包（比如本脚本自己写的 questions.json）
        course = (obj.get('course') or {}).get('title') or os.path.splitext(fn)[0]
        for label, p in (obj.get('pages') or {}).items():
            url = p.get('url') or ''
            if 'studentcourse' in url or label.startswith('章节'):
                continue  # 章节目录页不是题目页，别把它当成题库
            pages.append({'file': fn, 'course': course, 'label': label,
                          'title': p.get('title') or label, 'url': p.get('url') or '',
                          'kind': p.get('kind') or 'page',
                          'text': p.get('text') or '', 'html': p.get('html') or ''})
    return pages


def _authored_options(raw_type, raw_options, index):
    """校验并规范化 _自编题.json 的 options；判断题缺省补 A 对 / B 错，返回 [key, text] 列表。"""
    canonical = TYPE_CANON.get(raw_type)
    if raw_options is None:
        raw_options = []
    if not isinstance(raw_options, list):
        raise ValueError(f'{AUTHORED_FILE} 第 {index + 1} 项 options 需为数组')
    options, seen = [], set()
    for j, opt in enumerate(raw_options):
        if isinstance(opt, dict):
            key = str(opt.get('key') or '').strip().upper()
            text = str(opt.get('text') or '').strip()
        elif isinstance(opt, (list, tuple)) and len(opt) == 2:
            key, text = str(opt[0] or '').strip().upper(), str(opt[1] or '').strip()
        else:
            raise ValueError(f'{AUTHORED_FILE} 第 {index + 1} 项 options[{j}] 需为 {{key,text}} 或 [key,text]')
        if not re.fullmatch(r'[A-J]', key) or not text:
            raise ValueError(f'{AUTHORED_FILE} 第 {index + 1} 项 options[{j}] 的 key/text 不合法')
        if key in seen:
            raise ValueError(f'{AUTHORED_FILE} 第 {index + 1} 项 options 的 key 重复：{key}')
        seen.add(key)
        options.append((key, text))
    # 判断题页面不印选项；统一补成「A 对 / B 错」，与学习通题库结构保持一致。
    if canonical == 'judge' and not options:
        options = [('A', '对'), ('B', '错')]
    return options


def _authored_raw_item(item, index, auto_explain=True):
    """把 _自编题.json 的单题转成结构化原始字段；缺少关键字段、题型未知或答案越界时抛 ValueError。

    auto_explain=False 来自顶层 autoExplain:false，用于标记该科目只给答案、不自动补解析。"""
    if not isinstance(item, dict):
        raise ValueError(f'{AUTHORED_FILE} 第 {index + 1} 项需为对象')
    fields = {k: str(item.get(k) or '').strip() for k in ('source', 'type', 'stem', 'answer')}
    missing = [k for k in ('source', 'type', 'stem', 'answer') if not fields[k]]
    if missing:
        raise ValueError(f'{AUTHORED_FILE} 第 {index + 1} 项缺少字段：{", ".join(missing)}')
    raw_type = RAW_TYPE_BY_TYPE.get(fields['type'], fields['type'])
    canonical = TYPE_CANON.get(raw_type)
    if not canonical:
        raise ValueError(f'{AUTHORED_FILE} 第 {index + 1} 项题型不支持：{fields["type"]!r}')
    options = _authored_options(raw_type, item.get('options'), index)
    if canonical in ('single', 'multi', 'judge'):
        letters = _objective_letters(fields['answer'], canonical)
        if not letters or not set(letters) <= {k for k, _ in options}:
            raise ValueError(f'{AUTHORED_FILE} 第 {index + 1} 项答案不在选项中：{fields["answer"]!r}')
    # 自编题不依赖学习通原始 ID，未给 id 时用题号兜底，保证 raw_key 稳定。
    raw_id = str(item.get('id') or item.get('number') or index + 1)
    number = item.get('number') if isinstance(item.get('number'), int) else index + 1
    return {
        'raw_id': raw_id, 'number': number, 'raw_type': raw_type,
        'stem': fields['stem'], 'options': options, 'my_answer': '',
        'correct_answer': fields['answer'],
        'answer_source': str(item.get('answerSource') or '').strip(),
        'explain': str(item.get('explain') or '').strip(),
        'explain_source': str(item.get('explainSource') or '').strip(),
        'auto_explain': auto_explain is not False,
        'score': '', 'source': fields['source'],
        'keep_separate': bool(item.get('keepSeparate')),
    }


def load_authored_questions(data_dir):
    """读取可选的 数据/_自编题.json（老师 PPT / 自编题），返回原始题列表；文件不存在返回 []。

    参数：data_dir 为科目数据目录；返回与 parse_pages 同口径的 raw 字典列表；
    副作用：只读文件；格式非法时抛 ValueError（含文件名与位置），不写任何生成物。"""
    path = os.path.join(data_dir, AUTHORED_FILE)
    if not os.path.isfile(path):
        return []
    with open(path, encoding='utf-8-sig') as f:
        obj = json.load(f)
    items = obj.get('questions') if isinstance(obj, dict) else None
    if not isinstance(items, list):
        raise ValueError(f'{AUTHORED_FILE} 顶层需为含 questions 数组的对象')
    # 顶层 autoExplain:false 只关闭自动补解析，显式 explain 或人工覆盖仍优先。
    raw_auto = obj.get('autoExplain')
    if raw_auto is not None and not isinstance(raw_auto, bool):
        raise ValueError(f'{AUTHORED_FILE} 顶层 autoExplain 需为布尔值')
    auto_explain = True if raw_auto is None else raw_auto
    return [_authored_raw_item(item, i, auto_explain) for i, item in enumerate(items)]


def load_manual_rules(data_dir):
    """读取人工校对/剔除规则；文件不存在时返回空规则。"""
    path = os.path.join(data_dir, MANUAL_FILE)
    if not os.path.isfile(path):
        return {'exclude': {}, 'overrides': {}, 'idAliases': {}}
    with open(path, encoding='utf-8-sig') as f:
        obj = json.load(f) or {}
    aliases = {}
    for key, value in (obj.get('idAliases') or {}).items():
        try:
            aliases[str(key)] = int(value)
        except (TypeError, ValueError):
            continue
    return {
        'exclude': obj.get('exclude') or {},
        'overrides': obj.get('overrides') or {},
        'idAliases': aliases,
    }


LABEL_FILE = '_考纲标签.json'
TAG_KEY_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,63}$')
CHAPTER_KEY_RE = re.compile(r'^[a-z0-9][a-z0-9_-]{0,31}$')


def _parse_label_catalog(raw, errors):
    """校验章节与知识点目录，返回 (chapters, points)；points 记录每个知识点所属章节。"""
    chapters = {}
    raw_chapters = raw.get('chapters') if isinstance(raw.get('chapters'), list) else []
    for i, item in enumerate(raw_chapters):
        key = str(item.get('key') or '').strip() if isinstance(item, dict) else ''
        name = str(item.get('name') or '').strip() if isinstance(item, dict) else ''
        if not CHAPTER_KEY_RE.fullmatch(key) or not name:
            errors.append(f'章节第 {i + 1} 项 key 或 name 不合法')
        elif key in chapters:
            errors.append(f'章节 key 重复：{key}')
        else:
            chapters[key] = name
    if not chapters:
        errors.append('缺少有效章节定义')
    points = {}
    raw_points = raw.get('points') if isinstance(raw.get('points'), list) else []
    for i, item in enumerate(raw_points):
        key = str(item.get('key') or '').strip() if isinstance(item, dict) else ''
        name = str(item.get('name') or '').strip() if isinstance(item, dict) else ''
        chapter = str(item.get('chapter') or '').strip() if isinstance(item, dict) else ''
        if not TAG_KEY_RE.fullmatch(key) or not name or chapter not in chapters:
            errors.append(f'知识点第 {i + 1} 项 key、name 或所属章节不合法')
        elif key in points:
            errors.append(f'知识点 key 重复：{key}')
        else:
            points[key] = chapter
    if not points:
        errors.append('缺少有效知识点定义')
    return chapters, points


def _read_label_file(path):
    """读取 UTF-8（可带 BOM）标签 JSON；解析失败转成清晰的校验错误。"""
    try:
        with open(path, encoding='utf-8-sig') as f:
            return json.load(f)
    except Exception as e:
        raise ValueError(f'读取考纲标签失败：{path}：{e}')


def _validate_label_questions(raw, qs, chapters, points, errors):
    """逐题校验章节与知识点映射，返回按字符串题号索引的规范化结果。"""
    qmap = raw.get('questions')
    if not isinstance(qmap, dict):
        errors.append('questions 需为以题号为键的对象')
        qmap = {}
    expected = {str(q['id']) for q in qs}
    sort_key = lambda x: int(x) if x.isdigit() else x
    missing = sorted(expected - set(qmap), key=sort_key)
    extra = sorted(set(qmap) - expected, key=sort_key)
    if missing:
        errors.append('缺少题目映射：' + ', '.join(missing[:20]))
    if extra:
        errors.append('存在多余题目映射：' + ', '.join(extra[:20]))
    normalized = {}
    for qid_s in sorted(expected & set(qmap), key=sort_key):
        item = qmap.get(qid_s)
        if not isinstance(item, dict):
            errors.append(f'题目 {qid_s} 映射需为对象')
            continue
        chapter = str(item.get('chapter') or '').strip()
        if chapter not in chapters:
            errors.append(f'题目 {qid_s} 引用了未知章节：{chapter!r}')
            continue
        raw_points = item.get('points')
        if not isinstance(raw_points, list) or not raw_points:
            errors.append(f'题目 {qid_s} 缺少知识点')
            continue
        seen = []
        for p in raw_points:
            p = str(p or '').strip()
            if p not in points:
                errors.append(f'题目 {qid_s} 引用了未知知识点：{p!r}')
            elif points[p] != chapter:
                errors.append(f'题目 {qid_s} 的知识点 {p} 不属于章节 {chapter}')
            elif p in seen:
                errors.append(f'题目 {qid_s} 的知识点重复：{p}')
            else:
                seen.append(p)
        if seen:
            normalized[qid_s] = {'chapter': chapter, 'points': seen}
    return normalized


def load_exam_labels(data_dir, subject_key, qs):
    """读取并校验 _考纲标签.json；无标签文件返回 None，有文件时要求逐题唯一映射且知识点属于主章节。"""
    path = os.path.join(data_dir, LABEL_FILE)
    if not os.path.isfile(path):
        return None
    raw = _read_label_file(path)
    if not isinstance(raw, dict):
        raise ValueError('考纲标签顶层需为 JSON 对象')
    if raw.get('subjectKey') != subject_key:
        raise ValueError(f"考纲标签 subjectKey={raw.get('subjectKey')!r} 与当前科目 {subject_key!r} 不一致")
    errors = []
    chapters, points = _parse_label_catalog(raw, errors)
    normalized = _validate_label_questions(raw, qs, chapters, points, errors)
    if errors:
        raise ValueError('考纲标签校验失败：\n  ' + '\n  '.join(errors[:30]))
    return {'chapters': chapters, 'points': points, 'questions': normalized}


def _registry_path(root=None):
    root = root or os.path.normpath(os.path.join(HERE, '..', '题目'))
    return os.path.join(root, REGISTRY_FILE)


EXAM_TYPE_KEYS = ('single', 'multi', 'judge')


def _validate_exam(raw, where):
    """校验注册表条目的 exam 模考配比：需为对象、键只允许 single/multi/judge、值为 1–200 的整数。

    参数：raw 为 exam 原始值（缺省 None）；where 为告警前缀（科目 key 等描述）。
    返回：合法时返回按 single/multi/judge 顺序重建的 dict（可能为部分键）；未配置返回 None；
    非法时打印 ⚠ 告警并按「未配置」处理（返回 None，不让构建崩溃）。
    副作用：仅 print 告警。"""
    if raw is None:
        return None
    if not isinstance(raw, dict):
        print(f'  ⚠ 注册表 {where} 的 exam 需为 JSON 对象，已忽略')
        return None
    exam = {}
    for key, value in raw.items():
        if key not in EXAM_TYPE_KEYS:
            print(f'  ⚠ 注册表 {where} 的 exam 含未知键 {key!r}（只支持 single/multi/judge），已忽略整条 exam')
            return None
        if isinstance(value, bool) or not isinstance(value, int) or not 1 <= value <= 200:
            print(f'  ⚠ 注册表 {where} 的 exam.{key} 需为 1–200 的整数（当前 {value!r}），已忽略整条 exam')
            return None
        exam[key] = value
    # 按固定键序输出，注入前端与比较口径稳定。
    return {k: exam[k] for k in EXAM_TYPE_KEYS if k in exam}


def load_subject_registry(root=None):
    """读取题目目录下的统一科目注册表；缺文件或格式错误时返回空列表。"""
    path = _registry_path(root)
    if not os.path.isfile(path):
        return []
    try:
        with open(path, encoding='utf-8-sig') as f:
            obj = json.load(f) or {}
    except Exception as e:
        print(f'  ⚠ 读取科目注册表失败：{path}：{e}')
        return []
    out = []
    seen = set()
    for i, item in enumerate(obj.get('subjects') or []):
        if not isinstance(item, dict):
            continue
        key = str(item.get('key') or '').strip()
        name = str(item.get('name') or '').strip()
        dir_name = str(item.get('dir') or '').strip()
        if not re.fullmatch(r'[a-z0-9][a-z0-9-]{0,63}', key) or not name or not dir_name:
            print(f'  ⚠ 注册表第 {i + 1} 条科目字段不合法，已跳过')
            continue
        if key in seen:
            print(f'  ⚠ 注册表科目 key 重复：{key}，已跳过')
            continue
        seen.add(key)
        try:
            order = int(item.get('order', (i + 1) * 10))
        except (TypeError, ValueError):
            order = (i + 1) * 10
        status = str(item.get('status') or 'planned').strip().lower()
        if status not in ('active', 'planned', 'archived'):
            status = 'planned'
        entry = {
            'key': key, 'name': name, 'dir': dir_name, 'order': order, 'status': status,
        }
        # exam 为可选的模考题量配比；非法值已在 _validate_exam 内告警并忽略，不阻断构建。
        exam = _validate_exam(item.get('exam'), f'科目 {key}')
        if exam:
            entry['exam'] = exam
        out.append(entry)
    return sorted(out, key=lambda x: (x['order'], x['key']))


def resolve_subject_meta(out_dir):
    """按目录名匹配注册表；未登记的临时目录（如自测）生成稳定本地 key。"""
    abs_dir = os.path.normpath(os.path.abspath(out_dir))
    base = os.path.basename(abs_dir)
    for item in load_subject_registry():
        if item['dir'] == base:
            return {'key': item['key'], 'name': item['name'], 'order': item['order'], 'status': item['status']}
    import hashlib
    digest = hashlib.sha1(base.encode('utf-8')).hexdigest()[:8]
    return {'key': f'local-{digest}', 'name': base, 'order': 999, 'status': 'planned'}


def _active_subjects_with_banks(root=None):
    """返回 active 且已有非空 questions.json 的科目清单（按注册表顺序）。"""
    root = root or os.path.normpath(os.path.join(HERE, '..', '题目'))
    out = []
    for item in load_subject_registry(root):
        if item['status'] != 'active':
            continue
        qfile = os.path.join(root, item['dir'], '数据', 'questions.json')
        if not os.path.isfile(qfile):
            continue
        try:
            with open(qfile, encoding='utf-8-sig') as f:
                qs = (json.load(f) or {}).get('questions') or []
        except Exception as e:
            print(f'  ⚠ 读取 {qfile} 失败：{e}')
            continue
        if not qs:
            continue
        counts = Counter('short' if q.get('type') not in ('single', 'multi', 'judge') else q.get('type') for q in qs)
        row = {
            'key': item['key'], 'name': item['name'], 'dir': item['dir'], 'order': item['order'],
            'questionCount': len(qs),
            'counts': {k: counts.get(k, 0) for k in ('single', 'multi', 'judge', 'short')},
            'hotCount': sum(1 for q in qs if (q.get('count') or 0) > 1),
        }
        # 透传注册表校验后的 exam 配比到 @@SUBJECTS_JSON@@；未配置的科目不带该字段（前端回落默认）。
        if item.get('exam'):
            row['exam'] = dict(item['exam'])
        out.append(row)
    return out


def _exam_ratio_for_dir(dir_name, root=None):
    """按科目目录名取注册表里校验过的模考配比；未配置或目录不匹配返回 None，由前端回落默认配比。"""
    if not dir_name:
        return None
    for item in load_subject_registry(root):
        if item.get('dir') == dir_name:
            return dict(item['exam']) if item.get('exam') else None
    return None


def _legacy_parsed_to_raw(item):
    """把 parse_text 的旧字段转成结构化解析字段，供无 HTML 的样本页复用同一构建流程。"""
    return {
        'raw_id': f"text-{item.get('number') or 0}",
        'number': item.get('number') or 0,
        'raw_type': RAW_TYPE_BY_TYPE.get(item.get('type'), ''),
        'stem': item.get('stem') or '',
        'options': [(o.get('key', ''), o.get('text', '')) for o in item.get('options') or []],
        'my_answer': item.get('myAnswer') or '',
        'correct_answer': item.get('correctAnswer') or '',
        'explain': item.get('explain') or '',
        'score': item.get('score') or '',
        'marking': '',
        'source': item.get('source') or '',
    }


def parse_pages(pages, verbose=True):
    """优先解析原始 HTML 的 .questionLi；仅无 HTML 的旧数据退回可见文本解析。"""
    raw, skipped = [], []
    for p in pages:
        src = p['label']
        html = p.get('html') or ''
        items = []
        if 'questionLi' in html:
            items = parse_page_html(html, src)
            mode = '结构化 HTML'
        elif not html and p['kind'] != 'list' and not SKIP_LABEL.search(src) and RE_QPAGE.search(p['text']):
            items = [_legacy_parsed_to_raw(item) for item in parse_text(p['text'], src)]
            mode = '可见文本'
        else:
            skipped.append(f"{src}({p['kind']})")
            continue
        raw.extend(items)
        if verbose:
            print(f'  解析 {src}: {len(items)} 题（{mode}）')
    if verbose and skipped:
        print('  跳过非题目页: ' + ', '.join(skipped))
    return raw


def _judge_letter(value):
    """把判断题的对/错、A/B、true/false 统一映射成 A/B。"""
    v = re.sub(r'\s+', '', str(value or '')).upper()
    if v in ('A', '对', '正确', '√', 'T', 'TRUE', '是', '1'):
        return 'A'
    if v in ('B', '错', '错误', '×', 'X', 'F', 'FALSE', '否', '0'):
        return 'B'
    return ''


def _objective_letters(value, qtype):
    """把客观题答案规范成排序后的选项字母；单选只保留一个字母。"""
    if qtype == 'judge':
        return _judge_letter(value)
    letters = ''.join(sorted(set(re.findall(r'[A-J]', str(value or '').upper()))))
    if qtype == 'single' and len(letters) > 1:
        return letters[0]
    return letters


def normalize_blank_answer(text):
    """去掉单个填空的 `(1)` 编号；多个填空保留 (1)/(2) 与原换行。"""
    text = (text or '').strip()
    nums = re.findall(r'[（(](\d+)[)）]', text)
    if text and nums and len(set(nums)) == 1 and nums[0] == '1':
        return re.sub(r'^\s*[（(]\s*1\s*[)）]\s*', '', text, count=1).strip()
    return text


# 学习通页面上「答案解析：」后面为空时只跟一个按钮文字，这些不是真正的解析内容。
EXPLAIN_NOISE = {'AI讲解', '查看解析', '解析', '答案解析', '暂无解析', '无', '—', '-'}


def _clean_explain(text):
    """清理解析文本并去掉可能重复出现的“答案解析：”前缀；按钮文字等噪声视为无解析。"""
    text = (text or '').strip()
    text = re.sub(r'^\s*(?:答案解析|解析)\s*[:：]\s*', '', text).strip()
    return '' if text in EXPLAIN_NOISE else text


def _auto_explain(qtype, answer, options):
    """为缺少原页解析的客观题生成简洁的答案说明，不带选项字母以兼容选项乱序。"""
    if qtype == 'judge':
        return f"正确答案：{answer}。"
    hits = [f"「{o['text']}」" for o in options if o['key'] in answer]
    return '正确答案：' + '、'.join(hits) + '。' if hits else f'正确答案：{answer}。'


def _objective_value(value, qtype):
    """把原始客观题作答转成展示文本或字母答案。"""
    letters = _objective_letters(value, qtype)
    if qtype == 'judge':
        return letters, {'A': '对', 'B': '错'}.get(letters, '')
    return letters, letters


def _resolve_question_answer(raw, qtype, override):
    """解析答案来源并规范化答案字段；人工覆盖优先于原页答案。"""
    override = override or {}
    my_raw = (raw.get('my_answer') or '').strip()
    corr_raw = (raw.get('correct_answer') or '').strip()
    source = '正确答案' if corr_raw else ('我的答案' if my_raw else '原页无答案')
    chosen = corr_raw if corr_raw else my_raw
    if override.get('answer') not in (None, ''):
        chosen = str(override['answer']).strip()
        source = override.get('answerSource') or '人工校对'
    elif override.get('answerSource'):
        source = override['answerSource']
    elif raw.get('answer_source'):
        # 自编题可声明答案来源（如“PPT答案”），不再笼统标成学习通“正确答案”。
        source = str(raw['answer_source']).strip()
    if qtype in ('single', 'multi', 'judge'):
        letters, answer = _objective_value(chosen, qtype)
        _, my_text = _objective_value(my_raw, qtype)
        _, corr_text = _objective_value(corr_raw, qtype)
    else:
        letters = ''
        answer = normalize_blank_answer(chosen) if qtype == 'blank' else chosen
        my_text = normalize_blank_answer(my_raw) if qtype == 'blank' else my_raw
        corr_text = normalize_blank_answer(corr_raw) if qtype == 'blank' else corr_raw
    return {
        'answer': answer or '',
        'answerLetters': letters,
        'answerSource': source,
        'myAnswer': my_text or '',
        'correctAnswer': corr_text or '',
    }


def _resolve_question_explain(raw, qtype, answer, options, override):
    """解析原页/人工解析；缺少解析的客观题按需补一句简洁的正确答案说明。

    自编题顶层 autoExplain:false 会带出 auto_explain=False，此时只保留显式/人工解析，不自动补。"""
    override = override or {}
    explain = _clean_explain(raw.get('explain'))
    explain_source = str(raw.get('explain_source') or '').strip() or ('原页解析' if explain else '')
    if override.get('explain'):
        explain = _clean_explain(override['explain'])
        explain_source = override.get('explainSource') or '人工补充'
    if raw.get('auto_explain') is not False and qtype in ('single', 'multi', 'judge') and not explain and answer:
        explain = _auto_explain(qtype, answer, options)
        explain_source = '人工补充'
    return explain, explain_source


# AI 整理解析质量门口径与识别正则：题干子串、单选干扰项/错因、判断错题错因词。
AI_EXPLAIN_SOURCE = 'AI整理'
AI_EXPLAIN_CUE_RE = re.compile(
    r'不是|并非|不包括|不属于|不能|错在|有误|错误|混淆|颠倒|片面|夸大|缩小|绝对|'
    r'排除|无关|偷换|以偏概全|说反了|不对|不正确|不准确|不选|不属|误')
AI_EXPLAIN_REASON_RE = re.compile(
    r'错误|错|反了|有误|不正确|不对|不准确|片面|混淆|误|不是|并非|而非|而不是|不能|只有|'
    r'颠倒|夸大|缩小|绝对|说成|并未|没有|尚未|不需要|不仅仅|旧表述|沿用的是|不存在|不属于|模糊|未|无需')
AI_EXPLAIN_PUNC_RE = re.compile(r'[\s"“”\'‘’（）()《》〈〉【】\[\]。，,、？?：:；;！!—\-…·]')


def _explain_plain(text):
    """去掉标点与空白，便于比较解析是否点名了选项正文或复述题干。"""
    return AI_EXPLAIN_PUNC_RE.sub('', text or '')


def _explain_cites_option(option_text, explain):
    """判断单选解析是否点名某选项：多字选项看去标点正文，单字选项须带引号或“X项”。"""
    opt = _explain_plain(option_text)
    if not opt:
        return False
    if len(opt) >= 2:
        return opt in _explain_plain(explain)
    for left, right in (('“', '”'), ('"', '"'), ("'", "'"), ('‘', '’'), ('「', '」'), ('『', '』')):
        if left + opt + right in explain:
            return True
    return bool(re.search(r'(?:[A-J]\s*)?' + re.escape(opt) + r'\s*项', explain))


# AI 整理解析禁选项字母指代（前端默认选项乱序）：覆盖 X项、选项X、选X、X、Y、(X)、X“…”、X说法/正误。
AI_EXPLAIN_OPT_LETTER_RE = re.compile(
    r'[A-F]\s*项|选项\s*[A-F]|选\s*[A-F](?![A-Za-z0-9])|'
    r'[A-F]\s*(?:说法|表述|描述|正确|错误|不对|不正确|有误|排除|符合|不符合|是错|为误|为正确|为错误)|'
    r'(?<![A-Za-z0-9/])[A-F]\s*[、,，/和及与]\s*[A-F](?![A-Za-z0-9/])|'
    r'[（(\[]\s*[A-F]\s*[）)\]]|'
    r'(?<![A-Za-z0-9_\-/(])[A-F](?=[“"「『])')


def _explain_has_option_letter(q):
    """检测解析是否含选项字母指代；先屏蔽题干自带的代数/实体名（如 R(A,B)、专家 A、data['a']）。"""
    explain = q.get('explain') or ''
    stem = q.get('stem') or ''
    masked = explain
    # 屏蔽关系模式/函数依赖表达式（如 R(A,B)、R(A,B,C,D)、F={A→C, AD→B}）及 Python/C 语言语境、实体名。
    for pat in (r'\b[A-Z]\s*\([A-Z](?:\s*,\s*[A-Z])+\)', r'C\s*、\s*C\+\+', r'(?:专家|项目|关系|属性|表)\s*[A-F]'):
        masked = re.sub(pat, '〇〇', masked)
    has_schema_letters = bool(re.search(r'[A-Z]\s*\([A-Z](?:\s*,\s*[A-Z])+\)', stem))
    for m in re.finditer(r'(?<![A-Za-z0-9_\-/(])[A-F]\s*[、,，/和及与]\s*[A-F](?![A-Za-z0-9/])', masked):
        tok = m.group(0)
        # 若字母对出现在题干中、题干是关系模式表达式（含各属性字母），或题干含数据值 'A'，视为题干符号。
        letters = re.findall(r'[A-F]', tok)
        if (tok.replace(' ', '') in stem.replace(' ', '')
                or (has_schema_letters and all(ch in stem for ch in letters))
                or ("'" + tok[0] + "'" in stem)):
            masked = masked.replace(tok, '〇〇')
    return [m.group(0) for m in AI_EXPLAIN_OPT_LETTER_RE.finditer(masked)]


def _ai_explain_problems(q):
    """校验单道 AI 整理解析，返回不合格原因列表；无问题时返回空列表。"""
    explain = (q.get('explain') or '').strip()
    if not explain:
        return ['解析为空']
    problems = []
    stem = re.sub(r'\s+', '', q.get('stem') or '')
    if re.sub(r'\s+', '', explain) in stem:
        problems.append('解析是题干子串')
    letter_hits = _explain_has_option_letter(q)
    if letter_hits:
        problems.append('解析含选项字母指代（' + '、'.join(dict.fromkeys(letter_hits))[:24] + '）')
    qtype = q.get('type')
    if qtype == 'single':
        if not AI_EXPLAIN_CUE_RE.search(explain):
            problems.append('单选解析未说明错因/排除理由')
        answer = set(q.get('answerLetters') or '')
        wrong_options = [o for o in (q.get('options') or []) if o.get('key') not in answer]
        if not any(_explain_cites_option(o.get('text'), explain) for o in wrong_options):
            problems.append('单选解析未点名错误选项')
    elif qtype == 'judge' and q.get('answerLetters') == 'B' and not AI_EXPLAIN_REASON_RE.search(explain):
        problems.append('判断错题解析缺少错因词')
    return problems


def validate_ai_explains(qs, verbose=True):
    """执行 AI 整理解析质量门：返回不合格项列表；有错误时由构建入口中止并保留旧产物。"""
    errors = []
    for q in qs:
        if (q.get('explainSource') or '') != AI_EXPLAIN_SOURCE:
            continue
        for problem in _ai_explain_problems(q):
            errors.append(f"题目 {q.get('id')}（{TYPE_CN.get(q.get('type'), q.get('type'))}）：{problem}")
    if errors and verbose:
        print(f'  ⚠ AI 整理解析质量门未通过：{len(errors)} 处（不得为题干子串；单选须点名错误选项并说明错因；判断错题须含错因词）')
        for line in errors[:20]:
            print('    - ' + line)
        if len(errors) > 20:
            print(f'    - …另有 {len(errors) - 20} 处')
    return errors


def build_structured_question(raw, override=None):
    """把一条结构化原始题转成统一题库字段，并应用人工覆盖。"""
    override = override or {}
    raw_type = re.sub(r'（对错题）', '', (raw.get('raw_type') or '').strip())
    qtype = TYPE_CANON.get(raw_type)
    stem = (raw.get('stem') or '').strip()
    if not qtype or not stem:
        return None
    options = [{'key': k, 'text': (v or '').strip()} for k, v in (raw.get('options') or [])]
    # 允许 _人工校对.json 用 options 字典（如 {"D": "新文案"}）局部改写选项文本，避免改动原始学习通导出 JSON。
    opt_override = override.get('options')
    if isinstance(opt_override, dict):
        options = [
            {'key': o['key'], 'text': str(opt_override[o['key']]).strip() if o['key'] in opt_override else o['text']}
            for o in options
        ]
    fields = _resolve_question_answer(raw, qtype, override)
    explain, explain_source = _resolve_question_explain(raw, qtype, fields['answer'], options, override)
    fields.update({
        'explain': explain,
        'explainSource': explain_source,
        'number': raw.get('number') or 0,
        'rawId': str(raw.get('raw_id') or ''),
        'type': qtype,
        'stem': stem,
        'options': options,
        'score': raw.get('score') or '',
        'source': raw.get('source') or '',
        '_raw_key': f"{raw.get('source') or ''}::{raw.get('raw_id') or ''}",
        'key': norm_stem(stem),
    })
    return fields


def _merge_raw_questions(raw, rules, verbose=True):
    """按题型、题干与选项去重，合并同题来源、出现次数和更可信的答案/解析。"""
    merged, excluded = {}, []
    for item in raw:
        raw_key = f"{item.get('source') or ''}::{item.get('raw_id') or ''}"
        if raw_key in rules['exclude']:
            excluded.append(raw_key)
            continue
        q = build_structured_question(item, rules['overrides'].get(raw_key))
        if not q:
            continue
        # 题干相同但选项不同的两道单选/多选不是同一题（如多道「下列表述正确的是」），需把选项纳入去重键。
        # 自编题若显式标记 keepSeparate（如不同章节出现同一道原题），则额外纳入 raw_key 以保留在各章。
        opt_sig = tuple((o.get('key'), norm_stem(o.get('text'))) for o in (q.get('options') or []))
        k = (q['type'], q['key'], opt_sig, raw_key if item.get('keep_separate') else '')
        if k not in merged:
            q['sources'] = [q['source']]
            q['count'] = 1
            merged[k] = q
            continue
        m = merged[k]
        m['count'] += 1
        if q['source'] not in m['sources']:
            m['sources'].append(q['source'])
        if ANSWER_PRIORITY.get(q['answerSource'], 0) > ANSWER_PRIORITY.get(m['answerSource'], 0):
            for field in ('answer', 'answerLetters', 'answerSource', 'correctAnswer', 'myAnswer'):
                m[field] = q[field]
        if q['explain'] and not m['explain']:
            m['explain'], m['explainSource'] = q['explain'], q['explainSource']
        if not m['options'] and q['options']:
            m['options'] = q['options']
    if verbose:
        print(f'  去重后 {len(merged)} 题；人工剔除 {len(excluded)} 题')
        for raw_key in excluded:
            reason = rules['exclude'].get(raw_key) or {}
            if isinstance(reason, dict):
                reason = reason.get('reason', '')
            print(f'    - 剔除 {raw_key}：{reason}')
    return list(merged.values())


def _load_existing_index(data_dir):
    """读取旧 questions.json，建立旧题 ID 的稳定映射，尽量不打断用户进度。"""
    path = os.path.join(data_dir, 'questions.json')
    key_map, sn_map, max_id = {}, {}, 0
    if not os.path.isfile(path):
        return key_map, sn_map, max_id
    try:
        with open(path, encoding='utf-8-sig') as f:
            old_qs = (json.load(f) or {}).get('questions') or []
    except Exception:
        return key_map, sn_map, max_id
    for q in old_qs:
        try:
            qid = int(q.get('id'))
        except (TypeError, ValueError):
            continue
        max_id = max(max_id, qid)
        sources = q.get('sources') or ([q.get('source')] if q.get('source') else [])
        raw_id = q.get('rawId') or ''
        if raw_id and sources:
            key_map[f'{sources[0]}::{raw_id}'] = qid
        if len(sources) == 1 and q.get('number') is not None:
            sn_map[(sources[0], q.get('number'))] = qid
    return key_map, sn_map, max_id


def _assign_question_ids(qs, data_dir, rules):
    """优先复用旧 ID；拆分新增题用大于旧最大 ID 的新号，删除题号保留空洞。"""
    key_map, sn_map, max_existing = _load_existing_index(data_dir)
    used = set()
    for q in qs:
        qid = key_map.get(q.get('_raw_key'))
        if qid is None and len(q.get('sources') or []) == 1:
            qid = sn_map.get((q['sources'][0], q.get('number')))
        if qid is None:
            qid = rules['idAliases'].get(q.get('_raw_key'))
        if qid in used:
            qid = None
        q['id'] = qid
        if qid is not None:
            used.add(qid)
    pending = [q for q in qs if q['id'] is None]
    pending.sort(key=lambda q: (TYPE_ORDER.get(q['type'], 9), (q.get('sources') or [''])[0],
                                q.get('number') or 0, q.get('rawId') or ''))
    next_id = max([max_existing] + list(used) + [0]) + 1
    for q in pending:
        q['id'] = next_id
        used.add(next_id)
        next_id += 1
    for q in qs:
        for field in ('key', '_raw_key'):
            q.pop(field, None)
    return sorted(qs, key=lambda q: (TYPE_ORDER.get(q['type'], 9), q['id']))


def build(data_dir, out_dir, verbose=True):
    pages = load_pages(data_dir)
    authored = load_authored_questions(data_dir)
    if not pages and not authored:
        print(f'未在 {data_dir} 找到 JSON。先用 提取学习通作业.js 导出，放到该目录，或提供 {AUTHORED_FILE}。')
        return None
    if verbose:
        if pages:
            print(f'读入 {len(pages)} 个页面：')
        if authored:
            print(f'读入 {AUTHORED_FILE}：{len(authored)} 题')
    rules = load_manual_rules(data_dir)
    raw = parse_pages(pages, verbose) + authored
    qs = _merge_raw_questions(raw, rules, verbose)
    qs = _assign_question_ids(qs, data_dir, rules)
    meta = resolve_subject_meta(out_dir)
    for q in qs:
        q['uid'] = f"{meta['key']}:{q['id']}"
    labels = load_exam_labels(data_dir, meta['key'], qs)
    if labels:
        for q in qs:
            tag = labels['questions'][str(q['id'])]
            q['chapter'] = tag['chapter']
            q['points'] = tag['points']
    # AI 整理解析质量门：不合格时在写任何生成物前中止，避免坏解析进入题库与线上。
    if validate_ai_explains(qs, verbose):
        raise SystemExit(1)
    counts = Counter(q['type'] for q in qs)
    if verbose:
        print('\n题库统计（去重后）：')
        for t, c in counts.most_common():
            print(f'  {TYPE_CN[t]}: {c} 题')
        src_counts = Counter(q.get('answerSource') for q in qs)
        print('  答案来源：' + '，'.join(f'{k} {v}' for k, v in src_counts.items()))
        exp_counts = Counter(q.get('explainSource') or '无解析' for q in qs)
        print('  解析来源：' + '，'.join(f'{k} {v}' for k, v in exp_counts.items()))
        if labels:
            ch_counts = Counter(q['chapter'] for q in qs)
            used_chapters = [k for k in labels['chapters'] if ch_counts.get(k)]
            print(f"  考纲标签：已覆盖 {len(qs)} 题（{len(labels['chapters'])} 章，其中 {len(used_chapters)} 章有题）")
        noans = sum(1 for q in qs if not q['answerLetters'] and q['type'] in ('single', 'multi', 'judge'))
        if noans:
            print(f'  ⚠ 其中 {noans} 道客观题仍无有效答案')
    os.makedirs(out_dir, exist_ok=True)
    generated_from = [p['label'] for p in pages] + list(dict.fromkeys(q['source'] for q in authored))
    with open(os.path.join(data_dir, 'questions.json'), 'w', encoding='utf-8') as f:
        json.dump({'generatedFrom': generated_from, 'counts': dict(counts),
                   'subjectKey': meta['key'], 'subjectName': meta['name'],
                   'questions': qs}, f, ensure_ascii=False, indent=1)
    if meta['key'] == 'english':
        _sync_english_audio()
    write_md(out_dir, qs)
    write_html(os.path.join(out_dir, '刷题.html'), qs, out_dir)
    return qs


# ---------------------------------------------------------------- Markdown
def md_escape(s):
    return (s or '').replace('|', '\\|')


def _append_md_stem(lines, q, prefix=''):
    """写入题目标题；多行题干（实验报告/代码）用代码块保留换行。"""
    if '\n' in q['stem']:
        lines.append(f"### {q['id']}. {prefix}".rstrip())
        lines.append('')
        lines.append('```text')
        lines.extend(q['stem'].split('\n'))
        lines.append('```')
    else:
        lines.append(f"### {q['id']}. {prefix}{q['stem']}  ")
    lines.append('')
    if q.get('count', 1) > 1:
        lines.append(f"*出现 ×{q['count']}*")
        lines.append('')


def _append_md_explain(lines, q):
    """有解析时写入解析块，并标出原页解析或人工补充来源。"""
    explain = q.get('explain') or ''
    if not explain:
        return
    source = q.get('explainSource') or ''
    label = f"解析（{source}）" if source else '解析'
    if '\n' in explain:
        lines.append(f"**{label}：**")
        lines.append('')
        lines.append('```text')
        lines.extend(explain.split('\n'))
        lines.append('```')
    else:
        lines.append(f"**{label}：**{explain}")
    lines.append('')


def _append_md_answer(lines, q):
    """写入答案：多行答案用代码块保留缩进，空答案明确标注原页无答案。"""
    source = q.get('answerSource') or '未标注'
    answer = q.get('answer') or ''
    if q['type'] == 'judge':
        answer = {'A': '正确 √', 'B': '错误 ×'}.get(q.get('answerLetters'), answer)
    if answer and '\n' in answer:
        lines.append(f"**答案（依据：{source}）：**")
        lines.append('')
        lines.append('```text')
        lines.extend(answer.split('\n'))
        lines.append('```')
    elif answer:
        lines.append(f"**答案：{answer}**　（依据：{source}）")
    else:
        lines.append(f"**答案：原页未提供答案**　（依据：{source}）")
    lines.append('')


def _md_source_note(out_dir):
    """返回题库 Markdown 的来源说明行；存在 _自编题.json 时注明 PPT/自编题，否则沿用学习通口径。"""
    if os.path.isfile(os.path.join(out_dir, '数据', AUTHORED_FILE)):
        return '> 来源：老师课堂 PPT / 自编题（原始题源见 `数据\\_自编题.json`）。'
    return '> 来源：超星学习通「日常作业」已交作业复习页。'


def write_md(out_dir, qs):
    groups = defaultdict(list)
    for q in qs:
        groups[q['type']].append(q)

    files = {
        'single': ('01-单选题题库.md', '单选题'),
        'multi': ('02-多选题题库.md', '多选题'),
        'judge': ('03-判断题题库.md', '判断题'),
    }
    other = []
    for t in ('blank', 'short', 'code', 'compound', 'match', 'unknown'):
        other.extend(groups.get(t, []))

    for t, (fn, cn) in files.items():
        lst = groups.get(t, [])
        L = [f'# {cn}题库（{len(lst)} 题）', '',
             _md_source_note(out_dir),
             '> `出现×N` = 该题在作业里重复出现的次数，次数越高越可能是期末重点。',
             '> 需要交互式刷题请双击同目录下的 `刷题.html`。', '']
        if not lst:
            # 自编题科目本来就没有该题型，不再显示学习通抓取提示。
            if os.path.isfile(os.path.join(out_dir, '数据', AUTHORED_FILE)):
                L += ['**（本科目题库暂无此题型题目）**', '']
            else:
                L += ['**（本轮没有解析到该题型，可能需要用 __XXT.grabHere 手动补抓复习页）**', '']
        for q in lst:
            _append_md_stem(L, q)
            for o in q['options']:
                star = '✅' if q['answerLetters'] and o['key'] in q['answerLetters'] else '　'
                L.append(f"- {star} **{o['key']}**　{md_escape(o['text'])}")
            if q['options']:
                L.append('')
            _append_md_answer(L, q)
            _append_md_explain(L, q)
            L.append(f"<sub>来源：{', '.join(q['sources'])}</sub>")
            L.append('')
        open(os.path.join(out_dir, fn), 'w', encoding='utf-8').write('\n'.join(L))

    hint = ('期末的 5 道简答（阅读程序写结果）在 `00-考试要求与复习指南.md` 里有逐套的知识点清单。'
            if os.path.basename(os.path.normpath(out_dir)) == '大数据分析' else '')
    L = ['# 其他题型（填空 / 简答 / 阅读程序）', '', f'共 {len(other)} 条。{hint}', '']
    for q in other:
        _append_md_stem(L, q, prefix=f"[{TYPE_CN[q['type']]}] ")
        if q['options']:
            for o in q['options']:
                L.append(f"- **{o['key']}**　{md_escape(o['text'])}")
            L.append('')
        _append_md_answer(L, q)
        _append_md_explain(L, q)
        L.append(f"<sub>来源：{', '.join(q['sources'])}</sub>")
        L.append('')
    open(os.path.join(out_dir, '04-主观题与其他.md'), 'w', encoding='utf-8').write('\n'.join(L))


# ---------------------------------------------------------------- 刷题 HTML
# 模板单独放在 quiz_template.html，方便只改页面不动解析逻辑。
# 前端模块源码放在 前端\ 目录，模板里的 /*@@INCLUDE:xxx.js@@*/ 会在生成时内联成单文件。
# 单科离线页仍在使用的旧前端模块放在 前端\legacy\；统一 /quiz/ 已迁到 前端\ 下的 Vue 3 工程。
FRONTEND_DIR = os.path.join(HERE, '前端', 'legacy')
# Vue 工程根目录：统一 /quiz/ 单页应用的新入口（npm run build 直接输出到 _部署\quiz）。
VUE_DIR = os.path.join(HERE, '前端')
INCLUDE_RE = re.compile(r'/\*@@INCLUDE:([A-Za-z0-9_.\-]+)@@\*/')

with open(os.path.join(HERE, 'quiz_template.html'), encoding='utf-8') as _tf:
    HTML_TEMPLATE = _tf.read()

UI_CONFIG_PATH = os.path.join(HERE, 'ui_config.json')


def load_ui_config():
    """读取桌面端界面默认配置；文件不存在时返回空对象，由页面内置默认值兜底。"""
    if not os.path.isfile(UI_CONFIG_PATH):
        return {}
    with open(UI_CONFIG_PATH, encoding='utf-8-sig') as f:
        data = json.load(f)
    return data if isinstance(data, dict) else {}


def inline_frontend_modules(template):
    """把模板里的 /*@@INCLUDE:xxx.js@@*/ 替换成 前端\\xxx.js 源码；缺文件直接报错。"""
    def replace_one(match):
        name = match.group(1)
        path = os.path.join(FRONTEND_DIR, name)
        if not os.path.isfile(path):
            raise FileNotFoundError(f'模板引用了不存在的前端模块：{path}')
        with open(path, encoding='utf-8') as f:
            return f.read()
    return INCLUDE_RE.sub(replace_one, template)


def discover_subjects(current_subject=None, root=None):
    r"""从科目注册表返回 active 且已有题库的科目（供单科页的科目下拉使用）。"""
    root = root or os.path.normpath(os.path.join(HERE, '..', '题目'))
    out = []
    for item in _active_subjects_with_banks(root):
        out.append({'name': item['name'], 'href': f"../{item['dir']}/刷题.html"})
    if not out and current_subject:
        out.append({'name': current_subject, 'href': f'../{current_subject}/刷题.html'})
    return out


def write_html(path, qs, out_dir, subject=None, subjects=None, preview=False, demo=None, static_mode=False):
    """写出单科刷题 HTML；首选本地小服务读写学习记录，纯静态部署时只写浏览器 localStorage。"""
    data = json.dumps([{k: q.get(k, '') for k in ('uid', 'id', 'type', 'stem', 'options', 'answerLetters', 'answer',
                                                   'answerSource', 'count', 'sources', 'explain', 'explainSource')}
                       for q in (plain_question(q) for q in qs)],
                      ensure_ascii=False)
    # 输出目录本身就是科目目录（期末考试\题目\<科目>），不能再用父目录名，否则所有科目会共用一个标题/存储键。
    subject = subject or os.path.basename(os.path.normpath(os.path.abspath(out_dir)))
    title = subject + ' · 期末刷题'
    if subjects is None:
        subjects = discover_subjects(subject)
    ls_key = 'xxtquiz::' + title
    # 先内联前端模块（bank.js 里也有 @@DATA@@），再注入题库与页面配置。
    h = (inline_frontend_modules(HTML_TEMPLATE)
         .replace('@@DATA@@', data)
         .replace('@@TITLE@@', html_mod.escape(title))
         .replace('@@SUBJECT_JSON@@', json.dumps(subject, ensure_ascii=False))
         .replace('@@SUBJECTS_JSON@@', json.dumps(subjects, ensure_ascii=False))
         .replace('@@PREVIEW_JSON@@', 'true' if preview else 'false')
         .replace('@@STATIC_JSON@@', 'true' if static_mode else 'false')
         .replace('@@DEMO_JSON@@', json.dumps(demo or {}, ensure_ascii=False))
         .replace('@@LS_JSON@@', json.dumps(ls_key, ensure_ascii=False))
         .replace('@@UI_CONFIG_JSON@@', json.dumps(load_ui_config(), ensure_ascii=False))
         # 单科离线页的模考配比同样取科目注册表，保证与统一 /quiz/ 页一致（未配置时前端回落 60/5/10）。
         .replace('@@EXAM_RATIO_JSON@@', json.dumps(_exam_ratio_for_dir(subject), ensure_ascii=False)))
    with open(path, 'w', encoding='utf-8') as f:
        f.write(h)
    print(f'  → {path}')


def write_preview():
    """只生成 _模板\\刷题模板案例.html：不动任何真实科目的刷题.html 和题库数据。"""
    sample = os.path.join(HERE, '自测', '数据', 'questions.json')
    if not os.path.isfile(sample):
        print('缺少 自测\\数据\\questions.json，请先运行 build_quiz.py --dir 自测')
        return None
    with open(sample, encoding='utf-8') as f:
        qs = (json.load(f) or {}).get('questions') or []
    if len(qs) < 3:
        print('自测题库不足 3 题，无法生成模板案例')
        return None
    # 预置几条演示错题记录，方便第一次打开就能看到错误次数/错误率排序。
    base_ts = 1766000000000
    demo = {'collection': 'wrong', 'wrongSort': 'wrong', 'attempts': {}, 'wrong': {}}
    for idx, (total, wrong, pick) in enumerate(((3, 2, 'B'), (1, 1, 'A'), (4, 3, 'B'))):
        qid = str(qs[idx]['id'])
        demo['attempts'][qid] = {'total': total, 'wrong': wrong, 'lastWrongAt': base_ts + idx * 1000, 'lastPick': pick}
        demo['wrong'][qid] = {'pick': pick, 'at': base_ts + idx * 1000}
    out_path = os.path.normpath(os.path.join(HERE, '..', '_模板', '刷题模板案例.html'))
    subject = '刷题模板案例'
    write_html(out_path, qs, os.path.dirname(out_path), subject=subject,
               subjects=[{'name': subject, 'href': '刷题模板案例.html'}], preview=True, demo=demo)
    print('\n模板案例已生成（未改动任何现有科目页面）：', out_path)
    return out_path


def static_deploy_dir():
    """静态部署输出目录：放统一单页应用与根跳转页，不复制原始数据。"""
    return os.path.normpath(os.path.join(HERE, '..', '_部署'))


def write_spa_static(legacy=False):
    """按科目注册表生成统一 `/quiz/` 单页应用入口和根跳转页。

    默认走 Vue 工程构建（`_工具\\前端`：npm run build 直接输出到 `_部署\\quiz\\`），
    再由本脚本写运行时配置 `_部署\\quiz\\config.js`（科目清单 / API 地址 / 界面默认配置）。
    legacy=True 时退回旧的 quiz_spa_template.html 单文件内联（应急回滚用）。
    """
    catalog = _active_subjects_with_banks()
    if not catalog:
        print('没有 active 且已有题库的科目，无法生成 /quiz/ 单页应用')
        return None
    deploy_dir = static_deploy_dir()
    quiz_dir = os.path.join(deploy_dir, 'quiz')
    os.makedirs(quiz_dir, exist_ok=True)
    if legacy:
        out_path = _write_spa_legacy(quiz_dir, catalog)
    else:
        out_path = _write_spa_vue(quiz_dir, catalog)
    if not out_path:
        return None
    redirect_path = os.path.join(deploy_dir, 'index.html')
    # 根跳转：带显式 query/hash 原样交给 /quiz/；无参数时优先按本机记录跳回上次科目，否则回 /quiz/。
    redirect_script = (
        '(function () {\n'
        '  if (location.search || location.hash) { location.replace("/quiz/" + location.search + location.hash); return; }\n'
        '  var key = "";\n'
        '  try { key = String(localStorage.getItem("xxtquiz::last-subject") || "").trim(); } catch (e) {}\n'
        '  if (key) { location.replace("/quiz/?subject=" + encodeURIComponent(key)); return; }\n'
        '  location.replace("/quiz/");\n'
        '})();'
    )
    redirect = (
        '<!doctype html>\n<html lang="zh-CN">\n<head>\n<meta charset="utf-8">\n'
        '<meta name="viewport" content="width=device-width,initial-scale=1">\n'
        '<meta http-equiv="refresh" content="0; url=/quiz/">\n'
        '<title>期末刷题</title>\n'
        '<script>\n' + redirect_script + '\n</script>\n'
        '</head>\n<body>\n<p>正在前往 <a href="/quiz/">/quiz/</a> …</p>\n</body>\n</html>\n'
    )
    with open(redirect_path, 'w', encoding='utf-8') as f:
        f.write(redirect)
    print(f'\n统一单页应用已生成：{out_path}')
    print(f'运行时配置已生成：{os.path.join(quiz_dir, "config.js")}')
    print(f'根路径跳转页已生成：{redirect_path}')
    print('注册表中的 active 科目（前端启动时将从 /api/cloud/subjects 动态拉取）：'
          + '、'.join(f"{s['name']}({s['key']})" for s in catalog))
    return out_path


def write_spa_config(quiz_dir, catalog=None):
    """写 Vue 工程的运行时配置：只含 apiBase 与 uiConfig，科目目录由前端从 GET /api/cloud/subjects 动态拉取。"""
    cfg = {
        'apiBase': API_BASE_URL,
        'uiConfig': load_ui_config(),
    }
    body = ('// 由 build_quiz.py --static 生成，请勿手改；改动请编辑 _工具\\ui_config.json 后重新构建。\n'
            '// 科目目录已改为前端启动时从 GET /api/cloud/subjects 动态拉取（单一真源）。\n'
            'window.__QUIZ_CONFIG__ = ' + json.dumps(cfg, ensure_ascii=False, indent=2) + ';\n')
    path = os.path.join(quiz_dir, 'config.js')
    with open(path, 'w', encoding='utf-8') as f:
        f.write(body)
    return path


def _run_npm_build():
    """隐藏执行 npm run build（不弹窗、不抢焦点）。返回 (ok, 输出末尾若干行)。"""
    import shutil
    import subprocess

    npm = shutil.which('npm') or shutil.which('npm.cmd')
    if not npm:
        return False, 'PATH 里找不到 npm，请先安装 Node（或改用 --static-legacy 走旧模板）'
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if os.name == 'nt' else 0
    try:
        proc = subprocess.run([npm, 'run', 'build'], cwd=VUE_DIR, shell=False,
                              stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, encoding='utf-8', errors='replace',
                              creationflags=flags, timeout=900)
    except Exception as e:
        return False, f'构建进程启动失败：{e}'
    tail = [l for l in (proc.stdout or '').splitlines() if l.strip()][-12:]
    return proc.returncode == 0, '\n'.join(tail)


def _sync_english_audio():
    """增量同步英语 Neural MP3 音频（--soft 模式：缺依赖或离线只告警不阻断构建）。"""
    import subprocess

    script = os.path.join(HERE, 'generate_english_audio.py')
    if not os.path.isfile(script):
        return
    flags = getattr(subprocess, 'CREATE_NO_WINDOW', 0) if os.name == 'nt' else 0
    try:
        proc = subprocess.run([sys.executable, '-X', 'utf8', script, '--soft'],
                              cwd=HERE, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, encoding='utf-8', errors='replace',
                              creationflags=flags, timeout=300)
        if proc.stdout and proc.stdout.strip():
            print(proc.stdout.strip())
    except Exception as e:
        print(f'[英语音频] 自动增量同步跳过：{e}')


def _write_spa_vue(quiz_dir, catalog):
    """Vite 产物目录就是 _部署\\quiz：先增量同步英语音频并构建，再补写 config.js。"""
    if not os.path.isdir(VUE_DIR):
        print(f'缺少 Vue 工程目录：{VUE_DIR}')
        return None
    if not os.path.isdir(os.path.join(VUE_DIR, 'node_modules')):
        print(f'Vue 工程依赖未安装，请先在 {VUE_DIR} 执行 npm install')
        return None
    _sync_english_audio()
    print('正在构建 Vue 前端（npm run build，输出到 _部署\\quiz）…')
    ok, log = _run_npm_build()
    if not ok:
        print(f'Vue 前端构建失败：\n{log}')
        return None
    index = os.path.join(quiz_dir, 'index.html')
    if not os.path.isfile(index):
        print(f'构建结束但缺少产物：{index}')
        return None
    write_spa_config(quiz_dir, catalog)
    return index


def _write_spa_legacy(quiz_dir, catalog):
    """旧路径：quiz_spa_template.html 内联前端模块，生成单文件 /quiz/ 页面。"""
    tpl_path = os.path.join(HERE, 'quiz_spa_template.html')
    if not os.path.isfile(tpl_path):
        print(f'缺少单页应用模板：{tpl_path}')
        return None
    with open(tpl_path, encoding='utf-8') as f:
        template = f.read()
    page = (inline_frontend_modules(template)
            .replace('@@SUBJECTS_JSON@@', json.dumps(catalog, ensure_ascii=False))
            .replace('@@API_BASE_JSON@@', json.dumps(API_BASE_URL, ensure_ascii=False))
            .replace('@@UI_CONFIG_JSON@@', json.dumps(load_ui_config(), ensure_ascii=False)))
    out_path = os.path.join(quiz_dir, 'index.html')
    with open(out_path, 'w', encoding='utf-8') as f:
        f.write(page)
    print('（旧模板模式）已生成单文件页面，未写入 config.js')
    return out_path


def write_static(out_dir=None, legacy=False):
    """兼容旧的 --static 调用：统一重建权重 `/quiz/` 单页应用。"""
    return write_spa_static(legacy=legacy)


def dump_sample(data_dir, label_sub):
    pages = load_pages(data_dir)
    for p in pages:
        if label_sub.lower() in p['label'].lower():
            print('=' * 70, '\n', p['label'], p['url'])
            print(p['text'][:6000])
            return


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--dir', default=None, help='课程目录（其下需有 数据\\*.json），默认 ../题目/大数据分析')
    ap.add_argument('--dump-sample', nargs='?', const='', default=None, metavar='LABEL关键词')
    ap.add_argument('--preview', action='store_true', help='只生成 _模板\\刷题模板案例.html，不改真实科目')
    ap.add_argument('--static', action='store_true', help='从 数据\\questions.json 生成 _部署\\index.html 纯静态部署页（记录默认仅存浏览器，可选手动云同步）')
    ap.add_argument('--static-legacy', action='store_true', help='--static 的应急回滚：改用旧的 quiz_spa_template.html 单文件内联，不跑 Vue 构建')
    a = ap.parse_args()
    if a.preview:
        write_preview()
        return
    out_dir = os.path.normpath(os.path.join(HERE, a.dir)) if a.dir else os.path.normpath(os.path.join(HERE, '..', '题目', '大数据分析'))
    if a.static or a.static_legacy:
        write_static(out_dir, legacy=a.static_legacy)
        return
    data_dir = os.path.join(out_dir, '数据')
    if a.dump_sample is not None:
        return dump_sample(data_dir, a.dump_sample)
    if not os.path.isdir(data_dir):
        os.makedirs(data_dir, exist_ok=True)
        print(f'已建空目录 {data_dir}\n把浏览器导出的 xxt-*.json 放进来，再运行本脚本。')
        return
    qs = build(data_dir, out_dir)
    if qs:
        print('\n完成。刷题请双击：', os.path.join(out_dir, '刷题.html'))


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
