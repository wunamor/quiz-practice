import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  activeSpeechId,
  buildEnglishSpeechTexts,
  buildFilledEnglishSentence,
  normalizeSpeechText,
  playSpeak,
  primaryEnglishAnswer,
  resetSpeechForTest,
  speechState,
  toggleSpeak,
  youdaoAudioUrl,
} from '../utils/speech.js';

describe('英语朗读文本构造', () => {
  it('规范化弯引号与多余空白', () => {
    expect(normalizeSpeechText('  Freud’s   work  “test” ')).toBe('Freud\'s work "test"');
  });

  it('多答案斜杠形式取首个词形，便于单词发音', () => {
    expect(primaryEnglishAnswer('communication/communicative')).toBe('communication');
    expect(primaryEnglishAnswer('  识别 ')).toBe('');
  });

  it('填空题填回答案并去掉末尾词根提示', () => {
    expect(
      buildFilledEnglishSentence(
        'The ________ of the accident victims took some time. (identify)',
        'identification',
      ),
    ).toBe('The identification of the accident victims took some time.');
    expect(
      buildFilledEnglishSentence(
        'It provides students with the language and ________ skills. (communicate)',
        'communication/communicative',
      ),
    ).toBe('It provides students with the language and communication skills.');
  });

  it('仅 english 科目启用，且填空完整句仅在显示答案后生成', () => {
    const blank = {
      type: 'blank',
      stem: 'Satellites have ________ the science of weather prediction. (revolution)',
      answer: 'revolutionized',
    };
    const shortQ = {
      type: 'short',
      stem: '他苦思冥想了很久。',
      answer: 'He racked his brains for a long time but couldn’t come up with a solution.',
    };
    expect(buildEnglishSpeechTexts(blank, 'bigdata', true)).toEqual({ answerSpeech: '', stemSpeech: '' });
    expect(buildEnglishSpeechTexts(blank, 'english', false)).toEqual({ answerSpeech: 'revolutionized', stemSpeech: '' });
    expect(buildEnglishSpeechTexts(blank, 'english', true)).toEqual({
      answerSpeech: 'revolutionized',
      stemSpeech: 'Satellites have revolutionized the science of weather prediction.',
    });
    expect(buildEnglishSpeechTexts(shortQ, 'english', true)).toEqual({
      answerSpeech: "He racked his brains for a long time but couldn't come up with a solution.",
      stemSpeech: '',
    });
  });

  it('有道美音接口 URL 正确编码', () => {
    expect(youdaoAudioUrl("He couldn't go.")).toBe(
      'https://dict.youdao.com/dictvoice?audio=He%20couldn\'t%20go.&type=2',
    );
  });
});

describe('英语朗读播放控制', () => {
  let audioInstances = [];
  let origAudio;
  let origFetch;
  let origSpeechSynthesis;
  let origUtter;

  async function flushAsync() {
    for (let i = 0; i < 8; i++) await Promise.resolve();
  }

  beforeEach(() => {
    resetSpeechForTest();
    audioInstances = [];
    origAudio = globalThis.Audio;
    origFetch = globalThis.fetch;
    origSpeechSynthesis = window.speechSynthesis;
    origUtter = window.SpeechSynthesisUtterance;

    globalThis.fetch = vi.fn(() => Promise.resolve({
      ok: true,
      json: () => Promise.resolve({
        voice: 'en-US-AriaNeural',
        files: {
          identification: 'abc123.mp3',
          'He went home.': 'sent456.mp3',
        },
      }),
    }));
    globalThis.Audio = class FakeAudio {
      constructor() {
        this.src = '';
        this.referrerPolicy = '';
        this.preload = '';
        this.currentTime = 0;
        this.onplaying = null;
        this.onended = null;
        this.onerror = null;
        this.play = vi.fn(() => Promise.resolve());
        this.pause = vi.fn();
        audioInstances.push(this);
      }
    };
    window.speechSynthesis = {
      cancel: vi.fn(),
      speak: vi.fn(),
      getVoices: vi.fn(() => [
        { name: 'Microsoft David Desktop', lang: 'en-US' },
        { name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US' },
      ]),
    };
    window.SpeechSynthesisUtterance = class FakeUtterance {
      constructor(text) {
        this.text = text;
        this.lang = '';
        this.rate = 1;
        this.voice = null;
      }
    };
  });

  afterEach(() => {
    resetSpeechForTest();
    globalThis.Audio = origAudio;
    globalThis.fetch = origFetch;
    window.speechSynthesis = origSpeechSynthesis;
    window.SpeechSynthesisUtterance = origUtter;
  });

  it('优先播放预生成 Neural MP3，并支持再次点击停止', async () => {
    toggleSpeak('ans:1', 'identification');
    await flushAsync();
    expect(audioInstances.length).toBe(1);
    const a = audioInstances[0];
    expect(a.src).toContain('/audio/english/abc123.mp3');
    expect(activeSpeechId.value).toBe('ans:1');
    a.onplaying();
    expect(speechState.value).toBe('playing');

    toggleSpeak('ans:1', 'identification');
    expect(activeSpeechId.value).toBe('');
    expect(speechState.value).toBe('idle');
    expect(a.pause).toHaveBeenCalled();
  });

  it('预生成长句播放失败时自动回退浏览器优选 Natural 音色且 rate=1.0', async () => {
    toggleSpeak('ans:2', 'He went home.');
    await flushAsync();
    const a = audioInstances[0];
    expect(a.src).toContain('/audio/english/sent456.mp3');
    a.onerror();
    expect(window.speechSynthesis.speak).toHaveBeenCalledTimes(1);
    const utter = window.speechSynthesis.speak.mock.calls[0][0];
    expect(utter.voice.name).toContain('Natural');
    expect(utter.rate).toBe(1.0);
    expect(utter.text).toBe('He went home.');
    expect(activeSpeechId.value).toBe('ans:2');
    utter.onend();
    expect(activeSpeechId.value).toBe('');
  });

  it('manifest 缺失单词时回退有道美音，缺失长句时直接走优选 Natural 音色', async () => {
    toggleSpeak('ans:3', 'neurology');
    await flushAsync();
    expect(audioInstances[0].src).toBe('https://dict.youdao.com/dictvoice?audio=neurology&type=2');

    toggleSpeak('ans:4', 'This sentence is not in the manifest yet.');
    await flushAsync();
    expect(window.speechSynthesis.speak).toHaveBeenCalledTimes(1);
    expect(window.speechSynthesis.speak.mock.calls[0][0].voice.name).toContain('Natural');
  });

  it('playSpeak 为非翻转播放，并按 ended / stopped / error 准确回调 onDone', async () => {
    const events = [];
    playSpeak('ans:5', 'identification', { onDone: r => events.push(r) });
    await flushAsync();
    const a1 = audioInstances[0];
    a1.onended();
    expect(events).toEqual(['ended']);

    playSpeak('ans:6', 'identification', { onDone: r => events.push(r) });
    await flushAsync();
    // 再次调用 playSpeak 不翻转关闭，而是打断上一条并回报 stopped
    playSpeak('ans:6', 'identification', { onDone: r => events.push('2:' + r) });
    await flushAsync();
    expect(events).toEqual(['ended', 'stopped']);
    audioInstances[audioInstances.length - 1].onended();
    expect(events).toEqual(['ended', 'stopped', '2:ended']);
  });
});
