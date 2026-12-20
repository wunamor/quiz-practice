# -*- coding: utf-8 -*-
"""从学习通原始 HTML 中按题目 DOM 结构提取题目字段。

只在标准库上实现：先建轻量 DOM 树，再从 `.questionLi` 节点读取题干、选项、
学生答案、正确答案、解析和批阅标记，避免 `text` 字段丢换行、串答案。
"""
from html.parser import HTMLParser
import html as html_mod
import re

SKIP_TAGS = {'script', 'style', 'svg', 'noscript'}
VOID_TAGS = {
    'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
    'link', 'meta', 'param', 'source', 'track', 'wbr',
}
BLOCK_TAGS = {
    'p', 'div', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'table', 'thead',
    'tbody', 'tfoot', 'tr', 'td', 'th', 'caption', 'blockquote', 'pre',
    'section', 'article', 'header', 'footer', 'figure', 'figcaption',
    'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
}
RE_SKIP_HTML = re.compile(
    r'<!--.*?-->|<(script|style|svg|noscript)\b[^>]*>.*?</\1\s*>',
    re.I | re.S,
)
RE_OPTION = re.compile(r'^\s*([A-J])\s*[.、．:：)）]\s*(.*)$', re.S)
RE_QNUMBER = re.compile(r'^\s*(\d+)\s*[.、．)）]\s*')
RE_TYPE_MARK = re.compile(r'^\s*[（(]\s*([^()（）]{1,12}?)\s*[）)]\s*')


class Node:
    """DOM 节点：文本节点直接保存为 str，元素节点保存 tag/attrs/children。"""

    __slots__ = ('tag', 'attrs', 'children', 'parent')

    def __init__(self, tag, attrs=None, parent=None):
        self.tag = tag
        self.attrs = attrs or {}
        self.children = []
        self.parent = parent


class _DOMBuilder(HTMLParser):
    """把 HTML 片段构造成 Node 树，跳过脚本/样式并保留文本节点。"""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        self.root = Node('#document')
        self.stack = [self.root]

    def handle_starttag(self, tag, attrs):
        # 属性名统一小写，便于按 class/id/name/data/aria-* 查询。
        tag = tag.lower()
        node = Node(tag, {k.lower(): (v or '') for k, v in attrs}, self.stack[-1])
        self.stack[-1].children.append(node)
        if tag not in VOID_TAGS:
            self.stack.append(node)

    def handle_startendtag(self, tag, attrs):
        tag = tag.lower()
        node = Node(tag, {k.lower(): (v or '') for k, v in attrs}, self.stack[-1])
        self.stack[-1].children.append(node)

    def handle_endtag(self, tag):
        # 学习通页面偶有未闭合标签，向上找到同名节点再截断，避免树错位。
        tag = tag.lower()
        for i in range(len(self.stack) - 1, 0, -1):
            if self.stack[i].tag == tag:
                del self.stack[i:]
                return

    def handle_data(self, data):
        if data:
            self.stack[-1].children.append(data)


def parse_fragment(html):
    """解析一段 HTML 并返回根节点；脚本/样式/注释整块移除。"""
    text = html or ''
    text = RE_SKIP_HTML.sub('', text)
    parser = _DOMBuilder()
    parser.feed(text)
    parser.close()
    return parser.root


def has_class(node, name):
    """判断元素节点是否带指定 class。"""
    if not isinstance(node, Node):
        return False
    return name in (node.attrs.get('class') or '').split()


def node_classes(node):
    """返回节点的 class 列表。"""
    if not isinstance(node, Node):
        return []
    return (node.attrs.get('class') or '').split()


def iter_nodes(node):
    """深度优先遍历节点（含自身）。"""
    if not isinstance(node, Node):
        return
    yield node
    for child in node.children:
        if isinstance(child, Node):
            yield from iter_nodes(child)


def find_all(node, cls=None, tag=None):
    """按 class 和/或标签名查找全部后代节点。"""
    out = []
    for cur in iter_nodes(node):
        if cur is node:
            continue
        if tag and cur.tag != tag:
            continue
        if cls and not has_class(cur, cls):
            continue
        out.append(cur)
    return out


def find_first(node, cls=None, tag=None):
    """查找第一个满足 class / 标签名条件的后代节点。"""
    for cur in iter_nodes(node):
        if cur is node:
            continue
        if tag and cur.tag != tag:
            continue
        if cls and not has_class(cur, cls):
            continue
        return cur
    return None


def _append_text(text, out):
    """把文本节点格式化：保留 &nbsp; 产生的缩进，清理源码排版空白。"""
    if not text:
        return
    # HTML 标签间的换行缩进只作为词间空格，不能当成答案里的空行。
    if not text.strip():
        out.append(' ')
        return
    text = text.replace('\r\n', '\n').replace('\r', '\n')
    text = text.replace('\xa0', ' ').replace('\u3000', ' ').replace('\ufeff', '')
    text = text.replace('\t', '    ')
    out.append(text)


def _collect_text(node, out):
    """递归收集节点文本；块级标签转成换行，iframe 提取附件名。"""
    if isinstance(node, str):
        _append_text(node, out)
        return
    if not isinstance(node, Node):
        return
    if node.tag == 'iframe':
        fname = html_mod.unescape(node.attrs.get('filename') or '').strip()
        if fname:
            out.append('\n附件：' + fname + '\n')
        return
    if node.tag == 'br':
        out.append('\n')
        return
    is_block = node.tag in BLOCK_TAGS
    if is_block:
        out.append('\n')
    for child in node.children:
        _collect_text(child, out)
    if is_block:
        out.append('\n')


def normalize_text(text):
    """规范化提取文本：去掉空行，同时保留代码行的缩进。"""
    text = text.replace('\r\n', '\n').replace('\r', '\n').replace('\ufeff', '')
    text = text.replace('\xa0', ' ').replace('\u3000', ' ')
    lines = []
    for line in text.split('\n'):
        # 行尾空白不影响内容；全空行在 HTML 块级标签相邻时大量出现，统一移除。
        line = re.sub(r'[ \t]+$', '', line)
        if line.strip():
            lines.append(line)
    return '\n'.join(lines)


def node_text(node):
    """返回节点的结构化纯文本（保留换行与缩进）。"""
    if node is None:
        return ''
    out = []
    _collect_text(node, out)
    return normalize_text(''.join(out))


def _textarea_text(node):
    """读取 textarea：内容可能是转义后的富文本 HTML，需要再解析一次。"""
    if node is None:
        return ''
    raw = ''.join(child for child in node.children if isinstance(child, str))
    raw = html_mod.unescape(raw)
    if '<' in raw:
        return node_text(parse_fragment(raw))
    return normalize_text(raw)


def _clean_type_label(text):
    """清理题型标签两侧括号和空白。"""
    text = re.sub(r'^[\s(（]+|[\s)）]+$', '', text or '')
    return text.strip()


def _extract_type(node, h3):
    """优先读取 questionLi 的 typeName，再从标题里的题型标记兜底。"""
    label = _clean_type_label(node.attrs.get('typeName') or '')
    if label:
        return label
    for span in find_all(h3, cls='colorShallow'):
        label = _clean_type_label(node_text(span))
        if label:
            return label
    m = RE_TYPE_MARK.match(node_text(h3))
    return _clean_type_label(m.group(1)) if m else ''


def _extract_number(h3, node):
    """从标题题号或 aria-label 中提取题号。"""
    m = RE_QNUMBER.match(node_text(h3))
    if not m:
        m = re.search(r'(\d+)', node.attrs.get('aria-label') or '')
    return int(m.group(1)) if m else 0


def _extract_stem(h3, raw_type):
    """取 .qtContent；没有该节点时从整段标题移除题号和题型标记。"""
    content = find_first(h3, cls='qtContent')
    if content is not None:
        return node_text(content)
    stem = node_text(h3)
    stem = RE_QNUMBER.sub('', stem, count=1)
    if raw_type:
        stem = re.sub(
            r'^\s*[（(]\s*' + re.escape(raw_type) + r'\s*[）)]\s*',
            '', stem, count=1,
        )
    return stem.strip()


def _view_options(node, raw_type):
    """解析复习页的 ul.mark_letter 选项列表。"""
    ul = find_first(node, cls='mark_letter')
    if ul is None:
        return []
    out = []
    for li in find_all(ul, tag='li'):
        text = node_text(li)
        m = RE_OPTION.match(text)
        if m:
            out.append((m.group(1), m.group(2).strip()))
        elif text:
            out.append((chr(ord('A') + len(out)), text.strip()))
    return out


def _work_options(node, raw_type):
    """解析作答页的 div.answerBg 选项；判断题用 A/B 对应对/错。"""
    out = []
    for bg in find_all(node, cls='answerBg'):
        span = find_first(bg, cls='num_option')
        label = node_text(span) if span is not None else ''
        keydata = span.attrs.get('data', '') if span is not None else ''
        if '判断' in raw_type:
            key = 'A' if keydata == 'true' or label.upper() == 'A' else 'B'
        elif re.fullmatch(r'[A-J]', keydata.upper()):
            key = keydata.upper()
        elif re.fullmatch(r'[A-J]', label.upper()):
            key = label.upper()
        else:
            key = chr(ord('A') + len(out))
        body = find_first(bg, cls='answer_p')
        text = node_text(body) if body is not None else ''
        out.append((key, text.strip()))
    return out


def _extract_options(node, raw_type):
    """按页面类型提取选项，并统一整理判断题的选项文字。"""
    options = _work_options(node, raw_type)
    if not options:
        options = _view_options(node, raw_type)
    if '判断' in raw_type and not options:
        options = [('A', '对'), ('B', '错')]
    if '判断' in raw_type and len(options) == 2:
        options = [
            (key, {'正确': '对', '错误': '错', '√': '对', '×': '错'}.get(text, text))
            for key, text in options
        ]
    # 按选项字母排序，避免页面字段顺序异常。
    return sorted(options, key=lambda item: item[0])


def _selected_work_letters(node, raw_type):
    """作答页没有隐藏域时，从 aria-checked 选项回推学生已选项。"""
    chosen = []
    for bg in find_all(node, cls='answerBg'):
        if bg.attrs.get('aria-checked') != 'true':
            continue
        span = find_first(bg, cls='num_option')
        if span is None:
            continue
        label = node_text(span).upper()
        data = span.attrs.get('data', '')
        if '判断' in raw_type:
            chosen.append('A' if data == 'true' or label == 'A' else 'B')
        elif re.fullmatch(r'[A-J]', label):
            chosen.append(label)
        elif re.fullmatch(r'[A-J]', data.upper()):
            chosen.append(data.upper())
    if '判断' in raw_type and chosen:
        return '对' if chosen[0] == 'A' else '错'
    return ''.join(sorted(set(chosen)))


def _answer_from_hidden(node, qid, raw_type):
    """读取作答页隐藏域 answer<qid>，把 true/false 转为对/错。"""
    target = f'answer{qid}'
    for inp in find_all(node, tag='input'):
        if inp.attrs.get('id') == target or inp.attrs.get('name') == target:
            value = (inp.attrs.get('value') or '').strip()
            if '判断' in raw_type:
                return {'true': '对', 'false': '错'}.get(value.lower(), value)
            return value
    return _selected_work_letters(node, raw_type)


def _textarea_answer(node, qid):
    """读取作答页 blank/short 的 textarea 内容并还原富文本换行。"""
    for ta in find_all(node, tag='textarea'):
        name = ta.attrs.get('name') or ''
        ta_id = ta.attrs.get('id') or ''
        if (name == f'answer{qid}' or ta_id == f'answer{qid}'
                or name.startswith(f'answerEditor{qid}')):
            return _textarea_text(ta)
    return ''


def _extract_my_answer(node, qid, raw_type):
    """优先取 .stuAnswerContent；作答页改读隐藏域或 textarea。"""
    stu = find_first(node, cls='stuAnswerContent')
    if stu is not None:
        text = node_text(stu)
        if text:
            return text
    if '判断' in raw_type or '单选' in raw_type or '多选' in raw_type or '不定项' in raw_type:
        return _answer_from_hidden(node, qid, raw_type)
    return _textarea_answer(node, qid)


def _extract_field_text(node, cls):
    """读取某个 class 字段的纯文本；多个节点用换行连接。"""
    parts = [node_text(item) for item in find_all(node, cls=cls)]
    return '\n'.join(part for part in parts if part)


def _extract_score(node):
    """提取题目得分数字。"""
    score = find_first(node, cls='totalScore')
    text = node_text(score) if score is not None else ''
    m = re.search(r'-?\d+(?:\.\d+)?', text)
    return m.group(0) if m else ''


def _extract_marking(node):
    """读取批阅标记：dui=对，cuo=错，ban=半对。"""
    for name, label in (('marking_dui', 'dui'), ('marking_cuo', 'cuo'), ('marking_ban', 'ban')):
        if find_first(node, cls=name) is not None:
            return label
    return ''


def extract_question(node, source=''):
    """把一个 `.questionLi` 节点转成结构化字段字典。"""
    h3 = find_first(node, tag='h3', cls='mark_name') or find_first(node, tag='h3')
    raw_type = _extract_type(node, h3)
    qid = node.attrs.get('data') or re.sub(r'^question', '', node.attrs.get('id', ''))
    number = _extract_number(h3, node)
    return {
        'raw_id': qid,
        'number': number,
        'raw_type': raw_type,
        'stem': _extract_stem(h3, raw_type),
        'options': _extract_options(node, raw_type),
        'my_answer': _extract_my_answer(node, qid, raw_type),
        'correct_answer': _extract_field_text(node, 'rightAnswerContent'),
        'explain': _extract_field_text(node, 'qtAnalysis'),
        'score': _extract_score(node),
        'marking': _extract_marking(node),
        'source': source,
    }


def parse_page_html(html, source=''):
    """解析整页 HTML，返回所有 `.questionLi` 题目的字段列表。"""
    root = parse_fragment(html)
    questions = []
    for node in find_all(root, cls='questionLi'):
        item = extract_question(node, source)
        if item['stem'] or item['options']:
            questions.append(item)
    return questions
