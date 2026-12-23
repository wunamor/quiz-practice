#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""HTML 清洗回归测试：验证 iframe 附件、富文本代码、脚本/样式与比较符保护。"""
import json
import os
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, os.path.dirname(HERE))
sys.stdout.reconfigure(encoding='utf-8')

import build_quiz as bq

fails = 0


def ok(cond, msg):
    global fails
    print(('  OK ' if cond else '  FAIL ') + msg)
    if not cond:
        fails += 1


def eq(actual, expected, msg):
    ok(actual == expected, msg if actual == expected else f'{msg}（实际：{actual!r}）')


# 1. 学习通附件 iframe 转成可读附件名，空段落不留下空行。
raw_iframe = (
    '一、实验目的\n<p><br/></p><div class="editor-iframe" contenteditable="false">'
    '<iframe frameborder="0" src="/ananas/common-modules/attachment/insertCloud.html" '
    'filename="实验十二-机器学习.docx" filetype="docx" style="width:100%"></iframe>'
    '</div><p><br/></p><p><br/></p>'
)
eq(bq.plain_text(raw_iframe), '一、实验目的\n附件：实验十二-机器学习.docx',
   'iframe filename 输出附件名，空段落被移除')

# 2. <p> 包裹的代码逐行还原并解码 HTML 实体。
raw_code = (
    '题干\n<p>import matplotlib.pyplot as plt</p><p><br/></p>'
    '<p>plt.rcParams[&#39;font.sans-serif&#39;] = [&#39;SimHei&#39;]</p><p>plt.show()</p>'
)
eq(bq.plain_text(raw_code),
   "题干\nimport matplotlib.pyplot as plt\nplt.rcParams['font.sans-serif'] = ['SimHei']\nplt.show()",
   '<p> 代码按行转换且实体引号已解码')

# 3. 代码比较符不能被当成 HTML 标签删掉，包括无空格的 a<b and c>d。
code_like = "if score >= 90 and score <= 100:\nprint('A')\nif a<b and c>d:\nprint('x < y and z > w')"
eq(bq.plain_text(code_like), code_like, '代码中的 <、> 比较符与普通文本保持不变')

# 4. script / style / svg 整块移除，不把内部内容泄漏到题目里。
raw_script = '前<script>alert(1)</script>中<style>.x{color:red}</style>后<svg><path d="M0 0"/></svg>'
eq(bq.plain_text(raw_script), '前中后', 'script/style/svg 整块移除')

# 5. 转义后的标签文本按字面保留（HTML 清洗发生在实体解码之前）。
eq(bq.plain_text('&lt;p&gt;不是标签&lt;/p&gt;'), '<p>不是标签</p>',
   '实体编码的尖括号解码后按文本保留')

# 6. 题目字段批量清洗：stem/options/answer/myAnswer/correctAnswer/explain。
q = {
    'stem': '<p>实验题干</p><p><br/></p><p>第二行</p>',
    'options': [{'key': 'A', 'text': '<b>选项一</b>'}],
    'answer': '<p>答案A</p>',
    'myAnswer': '<p>我的答案</p>',
    'correctAnswer': '<p>正确答案</p>',
    'explain': '<p>解析第一行</p><p>解析第二行</p>',
}
cleaned = bq.plain_question(q)
ok(cleaned['stem'] == '实验题干\n第二行' and cleaned['options'][0]['text'] == '选项一'
   and cleaned['answer'] == '答案A' and cleaned['myAnswer'] == '我的答案'
   and cleaned['correctAnswer'] == '正确答案' and cleaned['explain'] == '解析第一行\n解析第二行',
   '题目各展示字段均完成纯文本规范化')
ok(q['stem'].startswith('<p>'), 'plain_question 返回副本，不修改传入题目对象')

# 7. 归一化题干也会清理标签，避免同一道 HTML 题被拆成重复题。
ok(bq.norm_stem('<p>重复题干</p>') == bq.norm_stem('重复题干') == '重复题干',
   'norm_stem 对 HTML 题干与纯文本题干得到同一 key')

# 8. 代码答案保留行首缩进与换行，只清行尾空白。
eq(bq.plain_text('    x = 1  \nif x:\n    print(x)'), '    x = 1\nif x:\n    print(x)',
   'plain_text 保留代码行首缩进并换行')

# 9. 结构化 HTML 解析：题干/解析保留换行，选项、学生答案与官方答案分字段读取。
structured_html = '''
<div class="questionLi singleQuesId" id="question123" data="123" typeName="单选题">
  <h3 class="mark_name"><span class="colorShallow">(单选题)</span>
    <span class="qtContent"><p>阅读代码：</p><pre>for i in range(2):
    print(i)</pre><p>输出？</p></span>
  </h3>
  <ul class="mark_letter"><li>A. 0 1</li><li>B. 1 2</li><li>C. 0 1 2</li><li>D. 0</li></ul>
  <div class="mark_answer"><span class="stuAnswerContent">A</span>
    <span class="rightAnswerContent">A</span>
    <div class="qtAnalysis"><p>range(2) 生成 0、1。</p></div>
  </div>
</div>'''
items = bq.parse_page_html(structured_html, '自测页')
eq(len(items), 1, '结构化 HTML 提取到一个 .questionLi')
if items:
    it = items[0]
    eq(it['raw_id'], '123', '读取 questionLi 的 data 题号 ID')
    eq(it['raw_type'], '单选题', '读取 typeName 题型')
    eq(it['stem'], '阅读代码：\nfor i in range(2):\n    print(i)\n输出？', '题干保留代码换行与缩进')
    eq(it['options'], [('A', '0 1'), ('B', '1 2'), ('C', '0 1 2'), ('D', '0')], '读取选项列表')
    eq((it['my_answer'], it['correct_answer'], it['explain']), ('A', 'A', 'range(2) 生成 0、1。'),
       '学生答案、正确答案、解析各自独立且不串行')

# 10. 结构化字段组装：答案来源优先级、人工覆盖、解析来源与填空题编号清理。
base = {'raw_id': '1', 'number': 1, 'raw_type': '判断题', 'stem': '判断题干',
        'options': [('A', '对'), ('B', '错')], 'my_answer': '对', 'correct_answer': '',
        'explain': '', 'score': '', 'marking': '', 'source': '自测页'}
mine = bq.build_structured_question(base)
eq((mine['answerLetters'], mine['answer'], mine['answerSource']), ('A', '对', '我的答案'),
   '只有学生作答时标记为“我的答案”')
ok(mine['explain'].startswith('正确答案：对') and mine['explainSource'] == '人工补充',
   '客观题缺解析时自动补简洁说明并标“人工补充”')
official = bq.build_structured_question(dict(base, correct_answer='错'))
eq((official['answerLetters'], official['answer'], official['answerSource']), ('B', '错', '正确答案'),
   '官方正确答案优先于学生作答')
fixed = bq.build_structured_question(base, {'answer': '错', 'answerSource': '人工校对',
                                           'explain': '人工解析', 'explainSource': '人工补充'})
eq((fixed['answerLetters'], fixed['answer'], fixed['answerSource'], fixed['explain'], fixed['explainSource']),
   ('B', '错', '人工校对', '人工解析', '人工补充'), '人工覆盖答案、解析及其来源')
empty = bq.build_structured_question(dict(base, my_answer=''))
eq((empty['answer'], empty['answerSource'], empty['explain']), ('', '原页无答案', ''),
   '原页无答案时保持空答案并标记来源')
blank = bq.build_structured_question(dict(base, raw_type='填空题', options=[], my_answer='',
                                          correct_answer='(1) sort_index()'))
eq(blank['answer'], 'sort_index()', '单个填空去掉 (1) 编号前缀')
multi_blank = bq.build_structured_question(dict(base, raw_type='填空题', options=[], my_answer='',
                                               correct_answer='(1) a\n(2) b'))
eq(multi_blank['answer'], '(1) a\n(2) b', '多个填空保留编号与换行')

# 11. _自编题.json：无学习通页面也能构建，保留声明的答案/解析来源并生成完整产物。
with tempfile.TemporaryDirectory() as tmp:
    subject_dir = os.path.join(tmp, '自测科目')
    data_dir = os.path.join(subject_dir, '数据')
    out_dir = subject_dir
    os.makedirs(data_dir)
    authored = {'questions': [
        {'id': 'a-cloze-1', 'number': 1, 'type': 'blank', 'source': 'PPT完形填空',
         'stem': 'He is ________ about the result. (confidence)', 'answer': 'confident',
         'answerSource': 'PPT答案', 'explain': 'be 动词后需形容词。', 'explainSource': 'AI整理'},
        {'id': 'a-trans-1', 'number': 2, 'type': 'short', 'source': 'PPT翻译',
         'stem': '翻译句子。(basis)', 'answer': 'Reference translation on an annual basis.',
         'answerSource': 'PPT答案', 'explain': 'on an annual basis 表示每年。', 'explainSource': 'AI整理'},
    ]}
    with open(os.path.join(data_dir, bq.AUTHORED_FILE), 'w', encoding='utf-8') as f:
        json.dump(authored, f, ensure_ascii=False)
    authored_qs = bq.build(data_dir, out_dir, verbose=False)
    eq(len(authored_qs), 2, '_自编题.json 可在没有学习通页面时独立构建')
    eq([(q['type'], q['answerSource'], q['explainSource']) for q in authored_qs],
       [('blank', 'PPT答案', 'AI整理'), ('short', 'PPT答案', 'AI整理')],
       '自编题保留 answerSource / explainSource')
    ok(os.path.isfile(os.path.join(out_dir, '刷题.html'))
       and os.path.isfile(os.path.join(data_dir, 'questions.json')),
       '自编题构建生成刷题.html 与 questions.json')
    single_md = open(os.path.join(out_dir, '01-单选题题库.md'), encoding='utf-8').read()
    ok('本科目题库暂无此题型题目' in single_md and '__XXT.grabHere' not in single_md,
       '自编题空题型 Markdown 使用中性提示')
    try:
        bq._authored_raw_item({'type': 'blank', 'stem': 'x'}, 0)
        ok(False, '自编题缺字段应抛 ValueError')
    except ValueError as exc:
        ok('缺少字段' in str(exc), '自编题缺字段时抛带原因的 ValueError')

if fails:
    print(f'\n{fails} 项失败')
    sys.exit(1)
print('\n全部通过')
