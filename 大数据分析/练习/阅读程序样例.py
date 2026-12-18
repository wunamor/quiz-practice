# -*- coding: utf-8 -*-
"""
阅读程序样例.py —— 大数据分析期末「简答题 5 题 20 分」的对口练习。

怎么用（这才是正确的用法）：
    1. 先别看本文件的注释，把 print 之前的代码抄到纸上；
    2. 手写在纸上：每行注释 + 预测运行结果；
    3. 再运行本文件，对照真实输出；
    4. 错了的那类考点，回去看对应章节任务点视频。

覆盖考试要求 docx 里三套卷的全部考点：
    例1 函数+while循环                （一套1 / 三套1）
    例2 字符串分割+切片反转+while+字符串方法（一套2）
    例3 列表+循环+条件+字符串方法        （二套5）
    例4 groupby+idxmax               （一套3）
    例5 groupby+agg聚合               （一套5）
    例6 列运算+np.where条件赋值+逻辑切片  （二套2）
    例7 dataframe+赋值+逻辑切片+排序     （三套3）
    例8 dataframe+replace+astype      （三套5）
    例9 正则 findall / match + 列表推导式（二套3 / 三套2）
    例10 分组柱状图（无文本输出，讲怎么答）（一套4 / 二套4）
    例11 双折线+填充区域（无文本输出，讲怎么答）（二套1 / 三套4）

运行：
    python 阅读程序样例.py
缺包时： pip install pandas numpy matplotlib
"""
import re

SEP = '=' * 64


def show(n, title, expect, got):
    print(f'\n{SEP}\n【例{n}】{title}\n{SEP}')
    print(f'>> 标准输出：\n{got}')


# --------------------------------------------------------------- 例1
def counter(limit, step=2):
    total = 0
    i = 1
    while i < limit:
        total += i
        i += step
    return total


# --------------------------------------------------------------- 例2
def reverse_words(s):
    words = s.split('-')
    out = ''
    k = len(words) - 1
    while k >= 0:
        out += words[k].upper() + '/'
        k -= 1
    return out.strip('/')


# --------------------------------------------------------------- 例3
def summarize(items):
    nums = [x for x in items if x.isdigit()]
    total = 0
    names = []
    for x in items:
        if x.isdigit():
            total += int(x)
        else:
            names.append(x.lower())
    return len(nums), total, ','.join(names)


# --------------------------------------------------------------- 例7
def slice_demo(df):
    d = df.copy()
    d['score'] = d['math'] * 0.6 + 10          # 新增列：列运算
    d2 = d[d['score'] > 60]                     # 逻辑切片
    return d2.sort_values('score', ascending=False)


# --------------------------------------------------------------- 例10/11 只讲答法
CHART_NOTE = """
例10 分组柱状图（一套4 / 二套4）——这种题「运行结果」不是文字，是**图形**，所以答案要写：
    (1) 图形类型：并列/分组柱状图，x 轴是什么，几组柱子；
    (2) 每组柱子的数量与高度（把 y 值报出来）；
    (3) 是否有 title / xlabel / ylabel / legend / grid，文字内容分别是什么；
    (4) 有没有 plt.show()（没有就不弹窗）；有没有 plt.savefig()（有则多生成一个图片文件）。
    关键套路：
        x = np.arange(len(labels))            # [0,1,2,...]
        w = 0.35
        plt.bar(x - w/2, a, w, label='A')     # 第一组往左偏移
        plt.bar(x + w/2, b, w, label='B')     # 第二组往右偏移 → 并排两组
        plt.xticks(x, labels)                 # 刻度必须回到中心，否则标签错位
    ⚠ 高频陷阱：忘了 plt.xticks() → x 轴显示 0.0 1.0 2.0；
       label 写在 plt.bar 里但没调 plt.legend() → 图例不显示。

例11 双折线+填充区域（二套1 / 三套4）——同样要写图形描述：
    (1) 几条线、各自颜色/线型/标记（'r--' = 红色虚线，'g^- ' = 绿色三角上标记）；
    (2) fill_between(x, y1, y2, alpha=0.3) 填充的是**哪两条曲线之间**、什么颜色、透明度多少；
    (3) 是否只填了 y1>y2 的区域（where= 参数）——这决定图形有没有“断开”；
    (4) title / xlabel / legend 的内容。
    ⚠ 高频陷阱：`alpha` 只影响透明度不影响有无填充；
       两个 y 顺序写反 → 填充区域上下颠倒（值不变但面积位置变）。
"""


def run():
    # 例1
    print(SEP + '\n【例1】函数 + while 循环\n' + SEP)
    print('counter(10)      =', counter(10))
    print('counter(10, 3)   =', counter(10, 3))
    print('counter(7, 2)    =', counter(7, 2))

    # 例2
    print('\n' + SEP + '\n【例2】字符串分割 + 切片反转 + while + 字符串方法\n' + SEP)
    print("reverse_words('red-green-blue') =", reverse_words('red-green-blue'))
    s = 'red-green-blue'
    print("s.split('-')        =", s.split('-'))
    print("s[::-1]             =", s[::-1])
    print("s.split('-')[::-1]  =", s.split('-')[::-1])
    print("'-'.join(s.split('-')[::-1]) =", '-'.join(s.split('-')[::-1]))
    print("s.upper().count('E')=", s.upper().count('E'))
    print("s.replace('green','G').strip('brluesd') =", s.replace('green', 'G').strip('brluesdG'))
    print("s.find('blue')      =", s.find('blue'), " s.find('xx') =", s.find('xx'))

    # 例3
    print('\n' + SEP + '\n【例3】列表 + 循环 + 条件 + 字符串方法\n' + SEP)
    print("summarize(['3','Ab','7','x','12']) =", summarize(['3', 'Ab', '7', 'x', '12']))

    # 例4/5/6/7/8：需要 pandas
    try:
        import pandas as pd
        import numpy as np
    except ImportError:
        print('\n' + SEP + '\n（未安装 pandas/numpy，例4~例9 跳过）\n' + SEP)
        print(CHART_NOTE)
        return

    df = pd.DataFrame({
        'name': ['Tom', 'Mary', 'Jim', 'Ann', 'Bob'],
        'cls': ['A', 'A', 'B', 'B', 'A'],
        'math': [88, 72, 95, 60, 78],
        'english': [70, 90, 65, 85, 80],
    })

    # 例4 groupby + idxmax
    print('\n' + SEP + '\n【例4】groupby + idxmax（每组数学最高的整行）\n' + SEP)
    print('原始 df:')
    print(df.to_string())
    print("\ndf.groupby('cls')['math'].idxmax() =")
    print(df.groupby('cls')['math'].idxmax().to_string())
    print('\ndf.loc[df.groupby("cls")["math"].idxmax()] =')
    print(df.loc[df.groupby('cls')['math'].idxmax()].to_string())
    print('\ndf.groupby("cls")["math"].max() =')
    print(df.groupby('cls')['math'].max().to_string())

    # 例5 groupby + agg
    print('\n' + SEP + '\n【例5】groupby + agg 聚合\n' + SEP)
    g = df.groupby('cls').agg({'math': ['mean', 'max'], 'english': 'sum', 'name': 'count'})
    print(g.to_string())
    print('\n列变成 (列名, 函数) 两层；df.groupby("cls").agg({"math":"mean"}) 单层时可直接 df["math"] 取')

    # 例6 列运算 + np.where + 逻辑切片
    print('\n' + SEP + '\n【例6】列运算 + np.where 条件赋值 + 逻辑切片\n' + SEP)
    d = df.copy()
    d['total'] = d['math'] + d['english']
    d['level'] = np.where(d['total'] >= 160, 'A', np.where(d['total'] >= 145, 'B', 'C'))
    print(d.to_string())
    print('\nd[d["math"] > 80][["name","math"]] =')
    print(d[d['math'] > 80][['name', 'math']].to_string())
    print('\nd.loc[d["cls"] == "A", "math"].mean() =', d.loc[d['cls'] == 'A', 'math'].mean())
    print('d[(d.math>70) & (d.english>70)] 行数 =', len(d[(d['math'] > 70) & (d['english'] > 70)]))
    print('注意：或要用 | ，不能用 and/or；& 两边必须加括号')

    # 例7 赋值 + 逻辑切片 + 排序
    print('\n' + SEP + '\n【例7】dataframe + 赋值 + 逻辑切片 + 排序\n' + SEP)
    r = slice_demo(df)
    print(r.to_string())
    print('\n降序排列；index 保留原值（不重置）——这是高频考点')
    print('若加 reset_index(drop=True)，index 变成 0,1,2…')

    # 例8 replace + astype
    print('\n' + SEP + '\n【例8】dataframe + replace + astype\n' + SEP)
    t = pd.DataFrame({'city': ['北京', '上海', '广州', '北京'],
                     'score': ['88', '92', '缺考', '75']})
    print('原始 dtypes:'); print(t.dtypes.to_string())
    u = t.replace('缺考', '0')
    u['score'] = u['score'].astype('int')
    print('\nreplace + astype 之后:')
    print(u.to_string())
    print('\nu.dtypes:'); print(u.dtypes.to_string())
    print('\n⚠ 不写 inplace=True 也不重新赋值 → 原表不变（判断题爱考）')
    print('⚠ replace({0:np.nan}) 会把 0 变 NaN：')
    print(u.replace({'score': {0: None}}).to_string())

    # 例9 正则
    print('\n' + SEP + '\n【例9】正则 findall / match / search + 列表推导式\n' + SEP)
    txt = 'order-2024-001, price 12.5 yuan; no.2023-888 done'
    print(f"文本: {txt}")
    print("re.findall(r'\\d+', txt)          =", re.findall(r'\d+', txt))
    print("re.findall(r'\\d\\d\\d\\d-\\d\\d\\d', txt) =", re.findall(r'\d{4}-\d{3}', txt))
    print("re.findall(r'(\\d+)-(\\d+)', txt)   =", re.findall(r'(\d+)-(\d+)', txt), '  ← 有分组 → list of tuple')
    print("re.findall(r'\\d+\\.\\d+', txt)      =", re.findall(r'\d+\.\d+', txt))
    m = re.match(r'\d+', txt)
    print("re.match(r'\\d+', txt)            =", m, ' ← match 从开头匹配，开头不是数字就 None')
    m2 = re.match(r'order', txt)
    print("re.match('order', txt).group()    =", m2.group(), ' span =', m2.span())
    m3 = re.search(r'price\s+(\d+\.\d+)', 'price 12.5 yuan')
    print(r"re.search(r'price\s+(\d+\.\d+)', 'price 12.5 yuan') =", m3)
    print('   .group() =', m3.group(), ' .group(1) =', m3.group(1), ' span =', m3.span())
    print('列表推导式:', [int(x) * 2 for x in re.findall(r'\d+', txt) if int(x) > 200])

    print(CHART_NOTE)


if __name__ == '__main__':
    import sys
    sys.stdout.reconfigure(encoding='utf-8')
    run()
