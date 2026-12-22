#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""
quiz_server.py —— 期末刷题本地小服务（只用 Python 标准库）。

作用：
    1. 启动后双击入口（启动刷题.cmd）会自动调用本脚本并打开浏览器；
    2. 提供 期末考试\ 下的静态刷题页面；
    3. 通过 /api/state 把各科学习记录读写到 题目\<科目>\数据\学习记录.json。

用法：
    python quiz_server.py --open          # 启动服务并打开浏览器
    python quiz_server.py --port 0        # 测试用：随机端口，不打开浏览器
"""
import argparse
import html as html_mod
import json
import os
import sys
import threading
import urllib.parse
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.normpath(os.path.join(HERE, '..'))  # 期末考试\ 目录
SUBJECTS_DIRNAME = '题目'                          # 题库统一放在 期末考试\题目\<科目>\
APP_ID = 'xxt-quiz-local'
DEFAULT_PORT = 8765
MAX_BODY_BYTES = 8 * 1024 * 1024


def _console_print(text):
    """写一行到控制台；pythonw 没有 stdout 时静默跳过，避免启动即崩。"""
    stream = sys.stdout
    if stream is None:
        return
    try:
        print(text, file=stream, flush=True)
    except OSError:
        pass


def subjects_root(root=None):
    """返回科目根目录：期末考试\题目\。"""
    return os.path.join(root or ROOT, SUBJECTS_DIRNAME)


def discover_subjects(root=None):
    r"""列出 题目\ 下已经生成「刷题.html + 数据/questions.json」的科目目录。"""
    base = subjects_root(root)
    subjects = []
    if not os.path.isdir(base):
        return subjects
    for name in sorted(os.listdir(base)):
        if name.startswith(('_', '.')):
            continue
        folder = os.path.join(base, name)
        if not os.path.isdir(folder):
            continue
        page = os.path.join(folder, '刷题.html')
        bank = os.path.join(folder, '数据', 'questions.json')
        if os.path.isfile(page) and os.path.isfile(bank):
            # URL 与磁盘结构保持一致：/题目/<科目>/刷题.html。
            href = '/%s/%s/刷题.html' % (urllib.parse.quote(SUBJECTS_DIRNAME), urllib.parse.quote(name))
            subjects.append({'name': name, 'href': href})
    return subjects


def subject_dir(name, root=None):
    """校验科目名并返回对应目录；拒绝路径分隔符、隐藏目录和不存在科目。"""
    base = subjects_root(root)
    if not name or name != os.path.basename(name) or name.startswith(('_', '.')):
        return None
    for item in discover_subjects(root):
        if item['name'] == name:
            return os.path.join(base, name)
    return None


def state_path(name, root=None):
    """返回某科学习记录文件的绝对路径；科目无效时返回 None。"""
    folder = subject_dir(name, root)
    return os.path.join(folder, '数据', '学习记录.json') if folder else None


def load_state(name, root=None):
    """读取某科学习记录；文件不存在返回 None，科目无效抛 LookupError。"""
    path = state_path(name, root)
    if not path:
        raise LookupError('科目不存在或还没有题库：%s' % name)
    if not os.path.isfile(path):
        return None
    with open(path, encoding='utf-8-sig') as f:
        state = json.load(f)
    if not isinstance(state, dict):
        raise ValueError('学习记录文件格式错误（顶层必须是对象）')
    return state


def save_state(name, state, root=None):
    """把学习记录原子写入 <科目>\数据\学习记录.json；返回写入路径。"""
    path = state_path(name, root)
    if not path:
        raise LookupError('科目不存在或还没有题库：%s' % name)
    if not isinstance(state, dict):
        raise ValueError('学习记录必须是 JSON 对象')
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(state, f, ensure_ascii=False, indent=1)
        f.flush()
        os.fsync(f.fileno())
    os.replace(tmp, path)
    return path


def build_index_html(subjects):
    """科目多于一个时返回科目选择页；零个时给出缺题库提示。"""
    if not subjects:
        body = '<div class="card">还没有可刷题的科目。<br>请先在对应科目目录运行 build_quiz.py 生成 刷题.html 和 数据\\questions.json。</div>'
    else:
        links = ''.join(
            '<li><a href="%s">%s</a></li>' % (html_mod.escape(s['href'], quote=True), html_mod.escape(s['name']))
            for s in subjects)
        body = '<h1>选择科目</h1><ul class="list">%s</ul>' % links
    return (
        '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        '<title>期末刷题 · 本地服务</title><style>'
        'body{margin:0;padding:36px 18px;background:#0f1216;color:#e6e9ef;font:16px/1.8 "Microsoft YaHei",sans-serif}'
        '.wrap{max-width:640px;margin:0 auto}.card{background:#171c22;border:1px solid #242c36;border-radius:12px;padding:18px}'
        'a{color:#8fc0ff;text-decoration:none}a:hover{text-decoration:underline}'
        '.list{list-style:none;padding:0;margin:14px 0 0}.list li{padding:10px 14px;margin:8px 0;background:#171c22;'
        'border:1px solid #242c36;border-radius:10px}'
        '</style></head><body><div class="wrap">%s</div></body></html>' % body
    )


class QuizHandler(SimpleHTTPRequestHandler):
    """静态文件 + /api 接口；只监听 127.0.0.1，不暴露到外网。"""

    server_version = 'QuizLocal/1.0'

    def __init__(self, *args, **kwargs):
        kwargs.setdefault('directory', str(ROOT))
        super().__init__(*args, **kwargs)

    def end_headers(self):
        # 页面和学习记录都不走浏览器缓存，避免改了题库/记录后看到旧内容。
        self.send_header('Cache-Control', 'no-cache, no-store, must-revalidate')
        super().end_headers()

    def log_message(self, fmt, *args):
        """静默日志，避免 pythonw 下写控制台失败。"""
        pass

    def _send_json(self, status, payload):
        body = json.dumps(payload, ensure_ascii=False).encode('utf-8')
        self.send_response(status)
        self.send_header('Content-Type', 'application/json; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _get_subject_param(self, parsed):
        return (urllib.parse.parse_qs(parsed.query).get('subject') or [''])[0]

    def _serve_index(self):
        subjects = discover_subjects(ROOT)
        if len(subjects) == 1:
            # Location 响应头必须是 ASCII，文件名和中文目录都要 percent-encode。
            target = ('/%s/%s/%s' % (urllib.parse.quote(SUBJECTS_DIRNAME),
                                     urllib.parse.quote(subjects[0]['name']),
                                     urllib.parse.quote('刷题.html')))
            self.send_response(302)
            self.send_header('Location', target)
            self.send_header('Content-Length', '0')
            self.end_headers()
            return
        body = build_index_html(subjects).encode('utf-8')
        self.send_response(200)
        self.send_header('Content-Type', 'text/html; charset=utf-8')
        self.send_header('Content-Length', str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path == '/api/health':
            return self._send_json(200, {'ok': True, 'app': APP_ID})
        if parsed.path == '/api/subjects':
            return self._send_json(200, {'subjects': discover_subjects(ROOT)})
        if parsed.path == '/api/state':
            return self._handle_get_state(parsed)
        if parsed.path == '/':
            return self._serve_index()
        return super().do_GET()

    def _handle_get_state(self, parsed):
        name = self._get_subject_param(parsed)
        try:
            state = load_state(name, ROOT)
        except LookupError as exc:
            return self._send_json(404, {'error': str(exc)})
        except (OSError, ValueError) as exc:
            return self._send_json(500, {'error': '读取学习记录失败：%s' % exc})
        return self._send_json(200, {'state': state})

    def do_POST(self):
        parsed = urllib.parse.urlparse(self.path)
        if parsed.path != '/api/state':
            return self._send_json(404, {'error': '接口不存在'})
        return self._handle_post_state(parsed)

    def _handle_post_state(self, parsed):
        name = self._get_subject_param(parsed)
        try:
            length = int(self.headers.get('Content-Length') or 0)
            if length <= 0 or length > MAX_BODY_BYTES:
                raise ValueError('请求体为空或过大')
            state = json.loads(self.rfile.read(length).decode('utf-8'))
            if not isinstance(state, dict):
                raise ValueError('学习记录必须是 JSON 对象')
            save_state(name, state, ROOT)
        except LookupError as exc:
            return self._send_json(404, {'error': str(exc)})
        except (ValueError, UnicodeDecodeError) as exc:
            return self._send_json(400, {'error': '请求格式错误：%s' % exc})
        except OSError as exc:
            return self._send_json(500, {'error': '保存学习记录失败：%s' % exc})
        return self._send_json(200, {'ok': True})


class QuizHTTPServer(ThreadingHTTPServer):
    daemon_threads = True


def probe_existing(port):
    """检查指定端口上是否已经运行着本刷题服务。"""
    try:
        with urllib.request.urlopen('http://127.0.0.1:%d/api/health' % port, timeout=0.5) as resp:
            data = json.loads(resp.read().decode('utf-8'))
        return data.get('app') == APP_ID
    except Exception:
        return False


def create_server(port=0, root=None):
    """创建本地服务实例；测试可传 port=0 让系统分配空闲端口。"""
    if root is not None:
        global ROOT
        ROOT = root
    return QuizHTTPServer(('127.0.0.1', port), QuizHandler)


def run(port=DEFAULT_PORT, open_browser=True):
    """启动服务；端口已被本服务占用时只打开浏览器，不重复起进程。"""
    if port and open_browser and probe_existing(port):
        url = 'http://127.0.0.1:%d/' % port
        _console_print('本地刷题服务已在运行：%s' % url)
        webbrowser.open(url)
        return 0
    server = None
    for offset in range(20):
        try:
            server = create_server(port + offset if port else 0)
            break
        except OSError:
            continue
    if server is None:
        _console_print('端口 %d 附近都被占用，无法启动本地刷题服务。' % port)
        return 1
    actual_port = server.server_address[1]
    url = 'http://127.0.0.1:%d/' % actual_port
    _console_print('期末刷题本地服务已启动：%s' % url)
    _console_print('关闭本窗口或按 Ctrl+C 可停止服务。')
    if open_browser:
        threading.Timer(0.25, lambda: webbrowser.open(url)).start()
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


def main():
    parser = argparse.ArgumentParser(description='期末刷题本地小服务')
    parser.add_argument('--port', type=int, default=DEFAULT_PORT, help='监听端口，默认 8765；0 表示随机端口')
    parser.add_argument('--open', action='store_true', help='启动后自动打开默认浏览器')
    args = parser.parse_args()
    return run(args.port, args.open)


if __name__ == '__main__':
    # pythonw 下 stdout/stderr 可能为 None，必须先判断再设置编码。
    if sys.stdout is not None:
        sys.stdout.reconfigure(encoding='utf-8')
    if sys.stderr is not None:
        sys.stderr.reconfigure(encoding='utf-8')
    sys.exit(main())
