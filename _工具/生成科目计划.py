# -*- coding: utf-8 -*-
r"""
生成科目计划.py —— 用 _模板\00-复习计划.md 给每个科目目录生成/刷新 00-复习计划.md。

不会覆盖你写过的内容：只有当目标文件不存在、或文件里含「（自动生成）」标记时才写入。
    python 生成科目计划.py            # 补缺失的
    python 生成科目计划.py --force    # 强制刷新自动生成的那些
"""
import argparse
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))
TPL = os.path.join(ROOT, '_模板', '00-复习计划.md')

HINTS = {
    '人工智能': '''## 这门课大概率的出题结构（等大纲确认）

概念类客观题为主：搜索与启发式（A*、贪心）、机器学习基础术语（监督/无监督、过拟合、
训练集与测试集）、神经网络（激活函数、梯度下降方向）、决策树信息增益、性能指标
（准确率/召回率/F1 的公式与适用场景）。**指标公式最容易出单选，且只有一步计算**，
背下来就是分。若考 Python 代码（sklearn 三行套路：fit / predict / score），
直接复用 `..\大数据分析\01-阅读程序题-模板与练法.md` 的读程序答法。''',
    '数字化生产运作管理': '''## 这门课大概率的出题结构（等大纲确认）

偏「概念 + 计算」混合：名词（节拍、在制品、生产周期、EOQ 经济订货批量、ABC 分类）、
单选多为流程与原则排序题，判断多为绝对化表述题。**计算题（EOQ、节拍、生产能力平衡、
线性规划图解）必须动笔算**，光看懂会算错。复习顺序建议：先把课后计算题做一遍 →
再做学习通客观题 → 最后过名词。''',
    '数字营销': '''## 这门课大概率的出题结构（等大纲确认）

概念 + 案例分析组合：4P/4C、STP、AISAS/SICAS、SEO/SEM、私域与公域、转化率与
GMV/客单价/ROI 公式、平台规则类细节题（爱出判断）。案例题的答法固定三段：
**指出所用理论 → 结合材料逐条对应 → 给结论/建议**，套模板比背概念更划算。''',
    '科研设计': '''## 这门课大概率的出题结构（等大纲确认）

方法论课，判断与单选集中在：文献综述、研究问题与假设的表述规范、变量与操作化、
抽样方法（概率 vs 非概率）、信度与效度、实验设计类型、问卷设计原则、伦理。
**「假设的规范表述」和「信度/效度关系」是判断题高发点**。若考论述，多半是
给一个研究设计让你找毛病——按「变量定义 → 抽样 → 工具 → 伦理 → 结论有效性」五项逐一挑。''',
    '项目管理': '''## 这门课大概率的出题结构（等大纲确认）

框架 + 计算双高：五大过程组 / 十大知识域的顺序与归属（爱出单选与判断）、
WBS 原则、关键路径法 CPM（**必考计算：ES/EF/LS/LF/浮动时间**）、挣值 EV/PV/AC、
CPI/SPI 判读、沟通渠道数 n(n-1)/2、风险响应策略。计算部分公式少但一定会出题，
把 CPM 和挣值两套题各做 3 遍就能拿稳。''',
    '英语': '''## 这门课大概率的出题结构（等大纲确认）

英语客观题刷不出「知识点」，只能刷**词汇与固定搭配**。建议：
1. 把 `数据\` 导出后跑 `build_quiz.py`，单选/判断里的**完形与词义辨析题**照抄进一个
   `错题本.md`，每天过一遍（背单词书性价比低于背自己错过的）。
2. 阅读题靠**定位**：先读题干的关键词，再回原文找同义替换，不要通读全文。
3. 作文/翻译按题型各准备 2 个模板句（开头、转折、结论），考前手写 3 篇掐时间。
4. 若听力占分，每天 1 段精听（1.0 倍速听写 + 1.5 倍速重听），比整卷模考有效。''',
}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--force', action='store_true')
    a = ap.parse_args()
    tpl = open(TPL, encoding='utf-8').read()
    made = 0
    for sub, hint in HINTS.items():
        d = os.path.join(ROOT, '题目', sub)
        if not os.path.isdir(d):
            os.makedirs(d, exist_ok=True)
        f = os.path.join(d, '00-复习计划.md')
        old = open(f, encoding='utf-8').read() if os.path.exists(f) else ''
        if old and '（自动生成）' not in old and not a.force:
            print(f'  跳过（你已有手写内容）：{sub}')
            continue
        body = tpl.replace('__SUB__', sub).replace('__HINT__', hint)
        body = body.replace('# 复习计划 ·', '<!-- （自动生成）\n# 复习计划 ·', 1)
        open(f, 'w', encoding='utf-8').write(body)
        os.makedirs(os.path.join(d, '数据'), exist_ok=True)
        made += 1
        print(f'  写入：{sub}\\00-复习计划.md')
    print(f'完成 {made} 个科目。')


if __name__ == '__main__':
    sys.stdout.reconfigure(encoding='utf-8')
    main()
