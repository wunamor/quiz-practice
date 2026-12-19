# -*- coding: utf-8 -*-
"""
把「章节视频 JSON」整理成 05-视频清单.md。

输入（默认在 ../题目/大数据分析/数据/ 下）：
  大数据分析-章节视频.json   —— 浏览器里跑 _inject_cards.js 抓到的任务点
  _章节小节.json             —— 小节编号/标题/chapterId
  _章节文本.txt              —— 章节页可见文本（用来取「项目N.xxx」的标题）

用法：
  python build_videos.py [--dir ../题目/大数据分析] [--json 数据文件] [--out 05-视频清单.md]
"""
import json
import re
import sys
import pathlib

BASE = pathlib.Path(__file__).resolve().parent
COURSE = '大数据分析工具基础'
LINK = ('https://mooc1.chaoxing.com/mycourse/studentstudy?chapterId={id}'
        '&courseId=261562118&clazzid=154754753&cpi=571526413'
        '&enc=af6caa9c3dbcb78be8c16b6744e13c27&mooc2=1&hidetype=0')

# 项目号 -> (优先级, 期末考纲对应, 一句话说明)
PRIORITY = {
    10: ('★★★', 'groupby/agg/idxmax、replace/astype、数据清洗',
         '一套第3、5题，三套第5题都在这里；阅读程序题最爱出的素材'),
    11: ('★★★', '分组柱状图、双折线+fill_between、子图、字体参数',
         '一套第4题、二套第1/4题、三套第4题 = 三套卷里每套都有的 2 题'),
    9:  ('★★★', 'DataFrame 创建/取列/运算、Series',
         '三套第3题、二套第2题的底子；看不懂 DataFrame 就别往下刷'),
    4:  ('★★', '列表/元组/字典、切片、可迭代对象、推导式',
         '一套第2题（切片反转）、三套第2题（列表推导式）+ 单选大户'),
    6:  ('★★', 're.findall / re.match、分组、flags',
         '二套第3题、三套第2题；正则的返回结构必须搞清楚'),
    8:  ('★★', 'ndarray、数组运算、np.where 条件赋值',
         '二套第2题；矩阵运算部分考得少，索引切片部分必看'),
    2:  ('★★', '函数定义/参数传递/返回值、递归、模块和包',
         '一/三套第1题「函数+while循环」'),
    1:  ('★', '环境、算法描述、程序构成、数据类型、运算符、流程控制',
         '基础中的基础；if/while 的执行顺序是阅读程序题的地基'),
    3:  ('★', '类与对象、继承、self',
         '只考单选/判断，不会进阅读程序题'),
    5:  ('★', 'open/读写/随机访问',
         '单选零星出现'),
    7:  ('★', '断点调试、try/except',
         '单选零星出现'),
    12: ('—', '（不在期末考纲内）',
         '考纲没有机器学习；时间紧直接跳过'),
}
ORDER = [10, 11, 9, 4, 6, 8, 2, 1, 3, 5, 7, 12]


def fmt_dur(sec):
    sec = int(sec or 0)
    if sec <= 0:
        return '—'
    h, rem = divmod(sec, 3600)
    m, s = divmod(rem, 60)
    return (f'{h}小时' if h else '') + f'{m}分{s:02d}秒'


def load(dirpath, name):
    p = dirpath / '数据' / name
    if not p.exists():
        sys.exit(f'缺少文件：{p}')
    return p


def project_names(txt_path):
    """从章节页可见文本里取「项目N.xxx」标题。"""
    out = {}
    for ln in txt_path.read_text('utf-8').splitlines():
        m = re.match(r'^项目\s*(\d+)\s*[\.、]?\s*(.+)$', ln.strip())
        if m:
            out[int(m.group(1))] = m.group(2).strip()
    return out


def main():
    args = sys.argv[1:]
    dirpath = BASE / '..' / '题目' / '大数据分析'
    if '--dir' in args:
        dirpath = pathlib.Path(args[args.index('--dir') + 1])
    dirpath = (BASE / dirpath).resolve() if not dirpath.is_absolute() else dirpath
    jf = '大数据分析-章节视频.json'
    if '--json' in args:
        jf = args[args.index('--json') + 1]

    data = json.loads(load(dirpath, jf).read_text('utf-8-sig'))
    secs = json.loads(load(dirpath, '_章节小节.json').read_text('utf-8-sig'))
    names = project_names(load(dirpath, '_章节文本.txt'))
    id_by_no = {s['no']: s['id'] for s in secs}

    sections = data['sections']
    by_proj = {}
    total_videos = total_sec = 0
    for no, obj in sections.items():
        pid = int(no.split('.')[0])
        items = obj.get('items') or []
        vids = [i for i in items if i.get('module') == 'insertvideo']
        others = [i for i in items if i.get('module') != 'insertvideo']
        if not vids and not others:
            continue
        g = by_proj.setdefault(pid, {'secs': [], 'n': 0, 'sec': 0})
        g['secs'].append((no, obj.get('title', ''), vids, others))
        g['n'] += len(vids)
        g['sec'] += sum(v.get('sec') or 0 for v in vids)
        total_videos += len(vids)
        total_sec += sum(v.get('sec') or 0 for v in vids)

    L = []
    L.append(f'# {COURSE} · 章节任务点视频清单')
    L.append('')
    L.append(f'> 来源：学习通「{COURSE}」章节页任务点，抓取于 {data.get("collectedAt", "2026-12-18")[:10]}。')
    L.append(f'> 共 **{total_videos} 个视频**，总时长 **{fmt_dur(total_sec)}**（约 {total_sec/3600:.1f} 小时）。'
             f'任务点完成状态 43/43，全部已刷过，这份表是用来**回看**的。')
    L.append('> 生成方式：`..\\..\\_工具\\build_videos.py`（数据在同目录 `数据\\` 下）。')
    L.append('')
    L.append('---')
    L.append('')
    L.append('## 一、按期末优先级排的回看顺序')
    L.append('')
    L.append('| 顺序 | 项目 | 视频数 | 时长 | 期末考纲对应 | 说明 |')
    L.append('| --- | --- | --- | --- | --- | --- |')
    for rank, pid in enumerate(ORDER, 1):
        g = by_proj.get(pid)
        if not g:
            continue
        pr, kg, note = PRIORITY.get(pid, ('★', '', ''))
        L.append(f'| {rank} | {pr} 项目{pid}.{names.get(pid, "")} | {g["n"]} | '
                 f'{fmt_dur(g["sec"])} | {kg} | {note} |')
    L.append('')
    L.append('> ⏱ 只回看 ★★★+★★ 的项目（'
             + '、'.join(f'项目{p}' for p in [10, 11, 9, 4, 6, 8, 2] if p in by_proj)
             + f'）≈ {fmt_dur(sum(by_proj[p]["sec"] for p in [10, 11, 9, 4, 6, 8, 2] if p in by_proj))}，'
               '2 倍速一遍 ≈ 3 小时，够排进两天。')
    L.append('')
    L.append('---')
    L.append('')
    L.append('## 二、逐项目清单')
    L.append('')
    for pid in ORDER:
        g = by_proj.get(pid)
        if not g:
            continue
        pr, kg, note = PRIORITY.get(pid, ('★', '', ''))
        L.append(f'### 项目{pid}.{names.get(pid, "")}　{pr}')
        L.append('')
        L.append(f'- 考纲对应：{kg}')
        if note:
            L.append(f'- 怎么用：{note}')
        L.append(f'- 小计：{g["n"]} 个视频，{fmt_dur(g["sec"])}')
        L.append('')
        L.append('| 小节 | 视频 / 任务点 | 时长 |')
        L.append('| --- | --- | --- |')
        for no, title, vids, others in sorted(g['secs'], key=lambda x: [int(y) for y in x[0].split('.')]):
            cid = id_by_no.get(no, '')
            link = LINK.format(id=cid) if cid else ''
            head = f'**{no}** ' + (f'[{title}]({link})' if link else title)
            if vids:
                for i, v in enumerate(vids):
                    nm = re.sub(r'\.(mp4|mov|flv|avi|wmv)$', '', v['name'], flags=re.I)
                    extra = f'　<sub>{v["size"]}</sub>' if v.get('size') else ''
                    cell = f'🎬 {nm}{extra}'
                    L.append(f'| {head if i == 0 else ""} | {cell} | {fmt_dur(v.get("sec"))} |')
            for o in others:
                nm = re.sub(r'\.(pdf|docx?|pptx?|xlsx?|zip|txt)$', '', o['name'], flags=re.I)
                L.append(f'| {"" if vids else head} | 📎 {nm} <sub>{o["module"]}</sub> | — |')
            if not vids and not others:
                L.append(f'| {head} | （无任务点） | — |')
        L.append('')
    L.append('---')
    L.append('')
    L.append('## 三、使用说明')
    L.append('')
    L.append('- 表里的链接是 `studentstudy?chapterId=…`，`enc` 是本次抓取时学习通现签的校验串，'
             '**可能过期**。打不开就回课程页 → 章节 → 右上角搜索框按标题搜，或直接按上表的编号找。')
    L.append('- 看视频的方法：**1.5～2 倍速，只看代码演示段，手上跟着敲**。'
             '期末考的是「读懂别人的程序、写出运行结果」，纯看等于没看。')
    L.append('- 视频之外的 📎 条目是课件/文档任务点，**阅读程序题的原始素材多半就在课件里**，优先翻带代码的。')
    L.append('- 章节结构里 `1.1` 是「任务」层、`1.1.1` 是「小节」层，视频可能挂在任意一层上。')
    L.append('')

    out = dirpath / '05-视频清单.md'
    if '--out' in args:
        out = dirpath / args[args.index('--out') + 1]
    out.write_text('\n'.join(L), 'utf-8')
    print(f'已写出 {out}')
    print(f'  视频 {total_videos} 个，总时长 {fmt_dur(total_sec)}')
    for pid in ORDER:
        g = by_proj.get(pid)
        if g:
            print(f'  项目{pid:<2} {PRIORITY.get(pid, ("★",))[0]:<4} {g["n"]:>2} 个  {fmt_dur(g["sec"])}')


if __name__ == '__main__':
    main()
