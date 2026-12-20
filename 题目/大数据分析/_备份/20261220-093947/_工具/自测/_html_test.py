#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""HTML 清洗回归测试：验证 iframe 附件、富文本代码、脚本/样式与比较符保护。"""
import os
import sys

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

if fails:
    print(f'\n{fails} 项失败')
    sys.exit(1)
print('\n全部通过')
