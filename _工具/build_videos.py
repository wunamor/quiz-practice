# -*- coding: utf-8 -*-
"""
把「章节视频 JSON」整理成 05-视频清单.md。

输入（默认在 ../题目/大数据分析/数据/ 下）：
  大数据分析-章节视频.json   —— 浏览器里跑 _inject_cards.js 抓到的任务点
  _章节小节.json             —— 小节编号/标题/chapterId
  _章节文本.txt              —— 章节页可见文本（用来取「项目N.xxx」的标题）
  _视频配置.json（可选，本地未入库配置）—— 存放 course / courseId / clazzid / cpi / enc / priority / order

用法：
  python build_videos.py [--dir ../题目/大数据分析] [--json 数据文件] [--out 05-视频清单.md]
                         [--config 本地配置.json] [--course 课程名]
                         [--course-id ID] [--clazzid ID] [--cpi ID] [--enc ENC]

环境变量（优先级低于命令行参数，高于本地配置文件）：
  XXT_COURSE / XXT_COURSE_ID / XXT_CLAZZID / XXT_CPI / XXT_ENC

注意：本脚本不硬编码任何课程 ID 或会话级 enc 校验串；缺省时仅输出章节标题而不生成外部跳转链接。
"""
import argparse
import json
import os
import pathlib
import re
import sys
import urllib.parse

BASE = pathlib.Path(__file__).resolve().parent
DEFAULT_CONFIG_NAME = '_视频配置.json'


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


def load_video_config(dirpath, args):
    """读取可选本地配置文件，并按 CLI > 环境变量 > 配置文件 顺序合并。"""
    cfg = {}
    cfg_path = pathlib.Path(args.config) if args.config else (dirpath / '数据' / DEFAULT_CONFIG_NAME)
    if not cfg_path.is_absolute():
        cfg_path = (BASE / cfg_path).resolve()
    if cfg_path.is_file():
        raw = json.loads(cfg_path.read_text('utf-8-sig'))
        if not isinstance(raw, dict):
            sys.exit(f'视频配置需为 JSON 对象：{cfg_path}')
        cfg = raw
    elif args.config:
        sys.exit(f'找不到指定配置文件：{cfg_path}')

    def pick(cli_val, env_key, cfg_key):
        if cli_val not in (None, ''):
            return str(cli_val).strip()
        env_val = os.environ.get(env_key, '').strip()
        if env_val:
            return env_val
        raw_val = cfg.get(cfg_key)
        return str(raw_val).strip() if raw_val not in (None, '') else ''

    priority = {}
    raw_pri = cfg.get('priority')
    if isinstance(raw_pri, dict):
        for k, v in raw_pri.items():
            try:
                pid = int(k)
            except (TypeError, ValueError):
                continue
            if isinstance(v, (list, tuple)) and len(v) >= 3:
                priority[pid] = (str(v[0]), str(v[1]), str(v[2]))
            elif isinstance(v, dict):
                priority[pid] = (str(v.get('level') or '★'), str(v.get('syllabus') or ''), str(v.get('note') or ''))

    order = []
    if isinstance(cfg.get('order'), list):
        for item in cfg['order']:
            try:
                pid = int(item)
            except (TypeError, ValueError):
                continue
            if pid not in order:
                order.append(pid)

    return {
        'course': pick(args.course, 'XXT_COURSE', 'course') or dirpath.name,
        'course_id': pick(args.course_id, 'XXT_COURSE_ID', 'courseId'),
        'clazzid': pick(args.clazzid, 'XXT_CLAZZID', 'clazzid'),
        'cpi': pick(args.cpi, 'XXT_CPI', 'cpi'),
        'enc': pick(args.enc, 'XXT_ENC', 'enc'),
        'priority': priority,
        'order': order,
        'config_path': cfg_path if cfg_path.is_file() else None,
    }


def build_study_link(chapter_id, cfg):
    """仅在配置齐备时拼装学习通链接；未提供 enc 时不写入该参数。"""
    if not chapter_id or not (cfg['course_id'] and cfg['clazzid'] and cfg['cpi']):
        return ''
    params = [
        ('chapterId', chapter_id),
        ('courseId', cfg['course_id']),
        ('clazzid', cfg['clazzid']),
        ('cpi', cfg['cpi']),
    ]
    if cfg['enc']:
        params.append(('enc', cfg['enc']))
    params.extend([('mooc2', '1'), ('hidetype', '0')])
    return 'https://mooc1.chaoxing.com/mycourse/studentstudy?' + urllib.parse.urlencode(params)


def parse_args(argv):
    ap = argparse.ArgumentParser(description='把学习通章节视频 JSON 整理成 05-视频清单.md')
    ap.add_argument('--dir', default=None, help='课程目录，默认 ../题目/大数据分析')
    ap.add_argument('--json', default=None, help='章节视频 JSON 文件名（默认按目录查找 *-章节视频.json）')
    ap.add_argument('--out', default='05-视频清单.md', help='输出文件名，默认 05-视频清单.md')
    ap.add_argument('--config', default=None, help=f'可选本地视频配置 JSON（默认 <dir>/数据/{DEFAULT_CONFIG_NAME}）')
    ap.add_argument('--course', default=None, help='课程标题（或设 XXT_COURSE）')
    ap.add_argument('--course-id', default=None, help='学习通 courseId（或设 XXT_COURSE_ID）')
    ap.add_argument('--clazzid', default=None, help='学习通 clazzid（或设 XXT_CLAZZID）')
    ap.add_argument('--cpi', default=None, help='学习通 cpi（或设 XXT_CPI）')
    ap.add_argument('--enc', default=None, help='会话级 enc 参数，勿提交仓库（或设 XXT_ENC）')
    return ap.parse_args(argv)


def main():
    args = parse_args(sys.argv[1:])
    dirpath = pathlib.Path(args.dir) if args.dir else (BASE / '..' / '题目' / '大数据分析')
    dirpath = (BASE / dirpath).resolve() if not dirpath.is_absolute() else dirpath
    jf = args.json or '大数据分析-章节视频.json'
    if not args.json and not (dirpath / '数据' / jf).exists():
        matches = sorted((dirpath / '数据').glob('*-章节视频.json'))
        if matches:
            jf = matches[0].name

    cfg = load_video_config(dirpath, args)
    course = cfg['course']
    priority = cfg['priority']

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

    order = [pid for pid in cfg['order'] if pid in by_proj]
    order.extend(pid for pid in sorted(by_proj) if pid not in order)
    focus_pids = [pid for pid in order if priority.get(pid, ('',))[0] in ('★★★', '★★')]
    has_links = bool(cfg['course_id'] and cfg['clazzid'] and cfg['cpi'])

    L = []
    L.append(f'# {course} · 章节任务点视频清单')
    L.append('')
    L.append(f'> 来源：学习通「{course}」章节页任务点，抓取于 {data.get("collectedAt", "")[:10] or "未知日期"}。')
    L.append(f'> 共 **{total_videos} 个视频**，总时长 **{fmt_dur(total_sec)}**（约 {total_sec/3600:.1f} 小时）。')
    L.append('> 生成方式：`..\\..\\_工具\\build_videos.py`（数据在同目录 `数据\\` 下，链接与优先级由本地配置或命令行/环境变量提供）。')
    L.append('')
    L.append('---')
    L.append('')
    L.append('## 一、按优先级排的回看顺序')
    L.append('')
    L.append('| 顺序 | 项目 | 视频数 | 时长 | 考纲对应 | 说明 |')
    L.append('| --- | --- | --- | --- | --- | --- |')
    for rank, pid in enumerate(order, 1):
        g = by_proj[pid]
        pr, kg, note = priority.get(pid, ('', '', ''))
        label = f'{pr} 项目{pid}.{names.get(pid, "")}'.strip()
        L.append(f'| {rank} | {label} | {g["n"]} | {fmt_dur(g["sec"])} | {kg} | {note} |')
    if focus_pids:
        L.append('')
        L.append('> ⏱ 只回看 ★★★+★★ 的项目（'
                 + '、'.join(f'项目{p}' for p in focus_pids)
                 + f'）≈ {fmt_dur(sum(by_proj[p]["sec"] for p in focus_pids))}。')
    L.append('')
    L.append('---')
    L.append('')
    L.append('## 二、逐项目清单')
    L.append('')
    for pid in order:
        g = by_proj[pid]
        pr, kg, note = priority.get(pid, ('', '', ''))
        heading = f'### 项目{pid}.{names.get(pid, "")}' + (f'　{pr}' if pr else '')
        L.append(heading)
        L.append('')
        if kg:
            L.append(f'- 考纲对应：{kg}')
        if note:
            L.append(f'- 怎么用：{note}')
        L.append(f'- 小计：{g["n"]} 个视频，{fmt_dur(g["sec"])}')
        L.append('')
        L.append('| 小节 | 视频 / 任务点 | 时长 |')
        L.append('| --- | --- | --- |')
        for no, title, vids, others in sorted(g['secs'], key=lambda x: [int(y) for y in x[0].split('.')]):
            cid = id_by_no.get(no, '')
            link = build_study_link(cid, cfg) if has_links else ''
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
    if has_links:
        L.append('- 表里的链接来自运行时配置；如包含 `enc` 校验串，**可能过期**，且请勿提交到公共仓库。')
    else:
        L.append('- 当前未传入 `courseId` / `clazzid` / `cpi`（可通过 `--config`、CLI 参数或环境变量提供），已省略外部跳转链接。')
    L.append('- 章节结构里 `1.1` 是「任务」层、`1.1.1` 是「小节」层，视频可能挂在任意一层上。')
    L.append('')

    out = pathlib.Path(args.out)
    out = out if out.is_absolute() else (dirpath / out)
    out.write_text('\n'.join(L), 'utf-8')
    print(f'已写出 {out}')
    print(f'  视频 {total_videos} 个，总时长 {fmt_dur(total_sec)}')
    for pid in order:
        g = by_proj[pid]
        pr = priority.get(pid, ('',))[0]
        print(f'  项目{pid:<2} {pr:<4} {g["n"]:>2} 个  {fmt_dur(g["sec"])}')


if __name__ == '__main__':
    main()
