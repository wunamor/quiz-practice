// 英语题目朗读工具：仅在英语科目（subjectKey === 'english'）启用。
// 播放优先级：
// 1. 预生成的 Neural MP3（./audio/english/<hash>.mp3，由 build_quiz.py 自动增量生成，走 ESA 边缘缓存）；
// 2. 短词缺失时尝试有道美音（type=2，referrerPolicy='no-referrer'）；
// 3. 兜底浏览器 speechSynthesis（优选 Natural / Online / Google US English 音色，rate = 1.0）。
import { ref } from 'vue';

export const activeSpeechId = ref('');
export const speechState = ref('idle'); // 'idle' | 'loading' | 'playing'

let sharedAudio = null;
let playToken = 0;
let activeOnDone = null;
let manifestPromise = null;
let manifestFiles = null; // Map<normalizedText, filename>

export function isEnglishSpeechSubject(subjectKey) {
  return String(subjectKey || '').toLowerCase() === 'english';
}

export function normalizeSpeechText(text) {
  return String(text == null ? '' : text)
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/\s+/g, ' ')
    .trim();
}

export function primaryEnglishAnswer(answer) {
  const norm = normalizeSpeechText(answer);
  if (!norm) return '';
  // 如 communication/communicative 取首个可用词形，避免读出斜杠或让 TTS 断句异常。
  const first = norm.split(/\s*[\/|｜]\s*/)[0].trim();
  return /[A-Za-z]/.test(first) ? first : '';
}

export function buildFilledEnglishSentence(stem, answer) {
  const word = primaryEnglishAnswer(answer);
  const rawStem = normalizeSpeechText(stem);
  if (!word || !rawStem || !/_{2,}/.test(rawStem)) return '';
  // 去掉填空题干末尾括号中的词根提示（例如 "(identify)"）。
  const withoutHint = rawStem.replace(/\s*[（(][A-Za-z\s'-]+[）)]\s*$/, '').trim();
  const filled = withoutHint.replace(/_{2,}/g, word);
  return /[A-Za-z]/.test(filled) ? filled : '';
}

export function buildEnglishSpeechTexts(q, subjectKey, ansVisible) {
  if (!q || !isEnglishSpeechSubject(subjectKey)) {
    return { answerSpeech: '', stemSpeech: '' };
  }
  const ansRaw = normalizeSpeechText(q.answer);
  const answerSpeech = q.type === 'blank'
    ? primaryEnglishAnswer(ansRaw)
    : (/[A-Za-z]/.test(ansRaw) ? ansRaw : '');
  const stemSpeech = (ansVisible && q.type === 'blank')
    ? buildFilledEnglishSentence(q.stem, q.answer)
    : '';
  return { answerSpeech, stemSpeech };
}

export function youdaoAudioUrl(text, accent = 2) {
  const norm = normalizeSpeechText(text);
  return `https://dict.youdao.com/dictvoice?audio=${encodeURIComponent(norm)}&type=${accent}`;
}

function isShortWord(text) {
  const norm = normalizeSpeechText(text);
  return !!norm && !/[.,!?;:]/.test(norm) && norm.split(' ').length <= 2;
}

function englishAudioBaseUrl() {
  if (typeof document !== 'undefined' && document.baseURI) {
    try { return new URL('./audio/english/', document.baseURI).toString(); } catch (e) { /* 回退相对路径 */ }
  }
  return './audio/english/';
}

export function localAudioUrlFor(text) {
  const norm = normalizeSpeechText(text);
  if (!norm || !manifestFiles || !manifestFiles[norm]) return '';
  return englishAudioBaseUrl() + manifestFiles[norm];
}

export function prefetchEnglishManifest() {
  if (manifestFiles) return Promise.resolve(manifestFiles);
  if (manifestPromise) return manifestPromise;
  if (typeof fetch !== 'function') return Promise.resolve({});
  const url = englishAudioBaseUrl() + 'manifest.json';
  manifestPromise = fetch(url, { cache: 'no-cache' })
    .then(res => (res && res.ok ? res.json() : null))
    .then(data => {
      manifestFiles = (data && data.files && typeof data.files === 'object') ? data.files : {};
      return manifestFiles;
    })
    .catch(() => {
      manifestPromise = null;
      return {};
    });
  return manifestPromise;
}

function pickBestEnglishVoice(synth) {
  if (!synth || typeof synth.getVoices !== 'function') return null;
  let voices = [];
  try { voices = synth.getVoices() || []; } catch (e) { return null; }
  const enUs = voices.filter(v => /^en[-_]US/i.test(v.lang || ''));
  const pool = enUs.length ? enUs : voices.filter(v => /^en/i.test(v.lang || ''));
  if (!pool.length) return null;
  const scorers = [
    v => /natural/i.test(v.name || ''),
    v => /online/i.test(v.name || ''),
    v => /google us english/i.test(v.name || ''),
    v => /samantha|ava|allison|aria|jenny|andrew/i.test(v.name || ''),
    v => /^en[-_]US/i.test(v.lang || ''),
  ];
  for (const test of scorers) {
    const hit = pool.find(test);
    if (hit) return hit;
  }
  return pool[0];
}

function finishSpeech(token, reason) {
  if (token !== playToken) return;
  const cb = activeOnDone;
  activeOnDone = null;
  activeSpeechId.value = '';
  speechState.value = 'idle';
  if (typeof cb === 'function') {
    try { cb(reason); } catch (e) { /* 忽略回调异常 */ }
  }
}

export function stopSpeech() {
  const prevCb = activeOnDone;
  activeOnDone = null;
  playToken += 1;
  if (sharedAudio) {
    try {
      sharedAudio.onplaying = null;
      sharedAudio.onended = null;
      sharedAudio.onerror = null;
      sharedAudio.pause();
      sharedAudio.currentTime = 0;
    } catch (e) { /* 忽略浏览器音频重置异常 */ }
  }
  try {
    if (typeof window !== 'undefined' && window.speechSynthesis && typeof window.speechSynthesis.cancel === 'function') {
      window.speechSynthesis.cancel();
    }
  } catch (e) { /* 忽略 TTS 取消异常 */ }
  activeSpeechId.value = '';
  speechState.value = 'idle';
  if (typeof prevCb === 'function') {
    try { prevCb('stopped'); } catch (e) { /* 忽略回调异常 */ }
  }
}

export function resetSpeechForTest() {
  stopSpeech();
  sharedAudio = null;
  activeOnDone = null;
  manifestPromise = null;
  manifestFiles = null;
}

function fallbackSpeak(token, text, onError) {
  if (token !== playToken) return;
  try {
    if (typeof window === 'undefined' || !window.speechSynthesis || typeof window.SpeechSynthesisUtterance !== 'function') {
      finishSpeech(token, 'error');
      if (onError) onError(new Error('浏览器不支持语音合成'));
      return;
    }
    const utter = new window.SpeechSynthesisUtterance(text);
    const voice = pickBestEnglishVoice(window.speechSynthesis);
    if (voice) utter.voice = voice;
    utter.lang = (voice && voice.lang) || 'en-US';
    utter.rate = 1.0;
    utter.onstart = () => { if (token === playToken) speechState.value = 'playing'; };
    utter.onend = () => finishSpeech(token, 'ended');
    utter.onerror = () => {
      if (token !== playToken) return;
      finishSpeech(token, 'error');
      if (onError) onError(new Error('语音合成播放失败'));
    };
    window.speechSynthesis.cancel();
    window.speechSynthesis.speak(utter);
    speechState.value = 'playing';
  } catch (err) {
    finishSpeech(token, 'error');
    if (onError) onError(err);
  }
}

function playAudioChain(token, urls, norm, onError) {
  if (token !== playToken) return;
  if (!urls.length || typeof Audio !== 'function') {
    fallbackSpeak(token, norm, onError);
    return;
  }
  const [url, ...rest] = urls;
  let advancing = false;
  const next = () => {
    if (advancing || token !== playToken) return;
    advancing = true;
    playAudioChain(token, rest, norm, onError);
  };
  try {
    if (!sharedAudio) sharedAudio = new Audio();
    sharedAudio.referrerPolicy = 'no-referrer';
    sharedAudio.preload = 'none';
    sharedAudio.onplaying = () => { if (token === playToken) speechState.value = 'playing'; };
    sharedAudio.onended = () => finishSpeech(token, 'ended');
    sharedAudio.onerror = () => next();
    sharedAudio.src = url;
    const played = sharedAudio.play();
    if (played && typeof played.catch === 'function') {
      played.catch(() => next());
    }
  } catch (e) {
    next();
  }
}

// 非翻转播放：供自动朗读使用，支持 onDone('ended' | 'error' | 'stopped') 与 onError。
export function playSpeak(id, text, opts) {
  const norm = normalizeSpeechText(text);
  const options = (opts && typeof opts === 'object') ? opts : {};
  const onError = typeof options.onError === 'function' ? options.onError : null;
  const onDone = typeof options.onDone === 'function' ? options.onDone : null;
  if (!id || !norm) {
    if (onDone) onDone('error');
    return false;
  }
  stopSpeech();
  const token = playToken;
  activeSpeechId.value = id;
  speechState.value = 'loading';
  activeOnDone = onDone;

  const start = () => {
    if (token !== playToken) return;
    const urls = [];
    const localUrl = localAudioUrlFor(norm);
    if (localUrl) urls.push(localUrl);
    // 只有单词或短语才补充有道在线发音；长句直接优先预生成 Neural MP3，缺失时回退优选自然音色。
    if (!localUrl && isShortWord(norm)) urls.push(youdaoAudioUrl(norm, 2));
    playAudioChain(token, urls, norm, onError);
  };

  if (manifestFiles) {
    start();
  } else {
    prefetchEnglishManifest().then(start);
  }
  return true;
}

export function toggleSpeak(id, text, onError) {
  const norm = normalizeSpeechText(text);
  if (!id || !norm) return;
  if (activeSpeechId.value === id && speechState.value !== 'idle') {
    stopSpeech();
    return;
  }
  playSpeak(id, norm, { onError });
}
