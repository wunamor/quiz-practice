#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""增量生成英语题库 Neural MP3 音频（基于 Microsoft Edge Neural TTS）。

作用：
- 读取 题目/英语/数据/questions.json，提取与前端 utils/speech.js 完全一致的朗读文本。
- 按文本 SHA-1 前 16 位命名 <hash>.mp3，存放在 _工具/前端/public/audio/english/。
- 仅生成缺失或过小的音频，并清理不再引用的旧音频，同时原子更新 manifest.json。
- 由 build_quiz.py 自动增量调用（--soft 模式下缺依赖或离线只告警不阻断构建）。
"""
import argparse
import asyncio
import hashlib
import importlib.util
import json
import os
import re
import sys

if hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8')
        sys.stderr.reconfigure(encoding='utf-8')
    except Exception:
        pass

HERE = os.path.dirname(os.path.abspath(__file__))
COURSE_ROOT = os.path.abspath(os.path.join(HERE, '..'))
QUESTIONS_PATH = os.path.join(COURSE_ROOT, '题目', '英语', '数据', 'questions.json')
OUT_DIR = os.path.join(HERE, '前端', 'public', 'audio', 'english')
MANIFEST_PATH = os.path.join(OUT_DIR, 'manifest.json')
DEFAULT_VOICE = 'en-US-AriaNeural'
MIN_AUDIO_BYTES = 100


def normalize_speech_text(text):
    if text is None:
        return ''
    s = str(text)
    s = s.replace('\u2018', "'").replace('\u2019', "'")
    s = s.replace('\u201c', '"').replace('\u201d', '"')
    s = re.sub(r'\s+', ' ', s).strip()
    return s


def primary_english_answer(answer):
    norm = normalize_speech_text(answer)
    if not norm:
        return ''
    first = re.split(r'\s*[/|｜]\s*', norm, maxsplit=1)[0].strip()
    return first if re.search(r'[A-Za-z]', first) else ''


def build_filled_english_sentence(stem, answer):
    word = primary_english_answer(answer)
    raw_stem = normalize_speech_text(stem)
    if not word or not raw_stem or not re.search(r'_{2,}', raw_stem):
        return ''
    without_hint = re.sub(r"\s*[（(][A-Za-z\s'-]+[）)]\s*$", '', raw_stem).strip()
    filled = re.sub(r'_{2,}', word, without_hint)
    return filled if re.search(r'[A-Za-z]', filled) else ''


def collect_texts(questions_path):
    with open(questions_path, 'r', encoding='utf-8') as f:
        data = json.load(f)
    texts = []
    seen = set()

    def add(s):
        norm = normalize_speech_text(s)
        if not norm or not re.search(r'[A-Za-z]', norm) or norm in seen:
            return
        seen.add(norm)
        texts.append(norm)

    for q in data.get('questions', []):
        qtype = q.get('type', '')
        ans = q.get('answer', '')
        if qtype == 'blank':
            add(primary_english_answer(ans))
            add(build_filled_english_sentence(q.get('stem', ''), ans))
        else:
            add(ans)
    return texts


def text_hash(text):
    return hashlib.sha1(text.encode('utf-8')).hexdigest()[:16]


def write_manifest(voice, files_map):
    os.makedirs(OUT_DIR, exist_ok=True)
    payload = {
        'voice': voice,
        'files': files_map,
    }
    tmp = MANIFEST_PATH + '.tmp'
    with open(tmp, 'w', encoding='utf-8', newline='\n') as f:
        json.dump(payload, f, ensure_ascii=False, indent=2, sort_keys=True)
        f.write('\n')
    os.replace(tmp, MANIFEST_PATH)


def read_existing_manifest():
    if not os.path.isfile(MANIFEST_PATH):
        return None
    try:
        with open(MANIFEST_PATH, 'r', encoding='utf-8') as f:
            return json.load(f)
    except Exception:
        return None


def prune_stale_files(valid_filenames):
    if not os.path.isdir(OUT_DIR):
        return 0
    removed = 0
    for name in os.listdir(OUT_DIR):
        if name.endswith('.mp3') and name not in valid_filenames:
            try:
                os.remove(os.path.join(OUT_DIR, name))
                removed += 1
            except OSError:
                pass
    return removed


async def generate_one(edge_tts, text, out_path, voice, sem, retries=3):
    tmp = out_path + '.tmp'
    last_err = None
    async with sem:
        for attempt in range(1, retries + 1):
            try:
                comm = edge_tts.Communicate(text, voice=voice)
                await comm.save(tmp)
                if not os.path.isfile(tmp) or os.path.getsize(tmp) < MIN_AUDIO_BYTES:
                    raise RuntimeError('生成的音频文件过小')
                os.replace(tmp, out_path)
                return True, None
            except Exception as exc:
                last_err = exc
                if os.path.isfile(tmp):
                    try:
                        os.remove(tmp)
                    except OSError:
                        pass
                if attempt < retries:
                    await asyncio.sleep(0.8 * attempt)
    return False, last_err


async def run_generation(missing, voice, concurrency):
    import edge_tts

    sem = asyncio.Semaphore(max(1, concurrency))
    tasks = [
        generate_one(edge_tts, text, os.path.join(OUT_DIR, filename), voice, sem)
        for text, filename in missing
    ]
    results = await asyncio.gather(*tasks)
    ok_count = 0
    failed = []
    for (text, filename), (ok, err) in zip(missing, results):
        if ok:
            ok_count += 1
        else:
            failed.append((text, filename, err))
    return ok_count, failed


def main():
    ap = argparse.ArgumentParser(description='增量生成英语题库 Neural MP3 音频')
    ap.add_argument('--voice', default=DEFAULT_VOICE, help=f'Edge TTS 音色，默认 {DEFAULT_VOICE}')
    ap.add_argument('--concurrency', type=int, default=4, help='并发数，默认 4')
    ap.add_argument('--check', action='store_true', help='仅检查缺失音频，不联网生成')
    ap.add_argument('--force', action='store_true', help='强制重新生成全部音频')
    ap.add_argument('--soft', action='store_true', help='缺依赖或网络失败时仅告警并退出 0（供构建钩子使用）')
    args = ap.parse_args()

    if not os.path.isfile(QUESTIONS_PATH):
        print(f'[英语音频] 未找到题库：{QUESTIONS_PATH}')
        return 0 if args.soft else 1

    texts = collect_texts(QUESTIONS_PATH)
    existing_manifest = read_existing_manifest()
    voice_changed = bool(existing_manifest and existing_manifest.get('voice') != args.voice)

    os.makedirs(OUT_DIR, exist_ok=True)
    desired = []
    missing = []
    for text in texts:
        filename = f'{text_hash(text)}.mp3'
        path = os.path.join(OUT_DIR, filename)
        desired.append((text, filename))
        if args.force or voice_changed or not os.path.isfile(path) or os.path.getsize(path) < MIN_AUDIO_BYTES:
            missing.append((text, filename))

    if args.check:
        print(f'[英语音频] 共需 {len(desired)} 条，缺失/待更新 {len(missing)} 条（voice={args.voice}）')
        return 0 if not missing else 2

    if not missing:
        files_map = {text: filename for text, filename in desired}
        removed = prune_stale_files(set(files_map.values()))
        if not existing_manifest or existing_manifest.get('files') != files_map or existing_manifest.get('voice') != args.voice:
            write_manifest(args.voice, files_map)
        print(f'[英语音频] 全部就绪（共 {len(desired)} 条，新增 0，清理 {removed}）')
        return 0

    if importlib.util.find_spec('edge_tts') is None:
        print(f'[英语音频] 跳过生成：未安装 edge-tts（待补 {len(missing)} 条）；可运行 pip install edge-tts')
        # 仍把已存在的音频写进 manifest，避免前端丢失已有缓存。
        present_map = {
            text: filename for text, filename in desired
            if os.path.isfile(os.path.join(OUT_DIR, filename)) and os.path.getsize(os.path.join(OUT_DIR, filename)) >= MIN_AUDIO_BYTES
        }
        if present_map:
            write_manifest(args.voice, present_map)
        return 0 if args.soft else 1

    print(f'[英语音频] 开始增量生成 {len(missing)} / {len(desired)} 条（voice={args.voice}）…')
    try:
        ok_count, failed = asyncio.run(run_generation(missing, args.voice, args.concurrency))
    except Exception as exc:
        print(f'[英语音频] 生成异常：{exc}')
        return 0 if args.soft else 1

    present_map = {
        text: filename for text, filename in desired
        if os.path.isfile(os.path.join(OUT_DIR, filename)) and os.path.getsize(os.path.join(OUT_DIR, filename)) >= MIN_AUDIO_BYTES
    }
    removed = prune_stale_files(set(present_map.values()))
    write_manifest(args.voice, present_map)

    if failed:
        sample = '; '.join(f'{fn}: {err}' for _, fn, err in failed[:3])
        print(f'[英语音频] 完成（成功 {ok_count}，失败 {len(failed)}，现有 {len(present_map)}/{len(desired)}，清理 {removed}）：{sample}')
        return 0 if args.soft else 1

    print(f'[英语音频] 生成完成（新增 {ok_count}，现有 {len(present_map)}/{len(desired)}，清理 {removed}）')
    return 0


if __name__ == '__main__':
    sys.exit(main())
