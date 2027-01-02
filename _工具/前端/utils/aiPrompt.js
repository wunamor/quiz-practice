/**
 * AI 问答提示词模板引擎：维护占位符元信息、默认模板、题目上下文映射与渲染函数。
 * 保证渲染出的选项顺序与答案字母严格跟随当前界面展示（与选项乱序开关一致）。
 */
import { canonicalToDisplay, displayOptions, isShort, questionTypeLabel } from './quiz.js';

/**
 * 提示词占位符定义列表（用于帮助说明与快捷插入胶囊）。
 * @typedef {object} AiPlaceholderDef
 * @property {string} token 完整占位符文本（如 {{stem}}）。
 * @property {string} key 占位符键名（如 stem）。
 * @property {string} label 胶囊短标签。
 * @property {string} desc 中文含义说明。
 */

/** @type {readonly AiPlaceholderDef[]} */
export const AI_PROMPT_PLACEHOLDERS = Object.freeze([
  Object.freeze({ token: '{{subject}}', key: 'subject', label: '科目', desc: '当前科目名称' }),
  Object.freeze({ token: '{{type}}', key: 'type', label: '题型', desc: '题目类型（单选/多选/判断/填空/简答等）' }),
  Object.freeze({ token: '{{stem}}', key: 'stem', label: '题干', desc: '题目题干全文' }),
  Object.freeze({ token: '{{options}}', key: 'options', label: '选项', desc: '按当前界面展示顺序排列的选项（与选项乱序一致）' }),
  Object.freeze({ token: '{{answer}}', key: 'answer', label: '正确答案', desc: '正确答案及当前展示字母' }),
  Object.freeze({ token: '{{explain}}', key: 'explain', label: '已有解析', desc: '题库已有解析，无则为「无」' }),
  Object.freeze({ token: '{{userAnswer}}', key: 'userAnswer', label: '我的作答', desc: '当前所选/所填内容，未答则为「尚未作答」' }),
  Object.freeze({ token: '{{wrongReasonHint}}', key: 'wrongReasonHint', label: '错因追问', desc: '答错时自动补充「我选择了 xxx，请重点解释…」提示，否则留空' }),
]);

/** 首次/新开会话默认提示词模板（多学科通用教学版）。 */
export const DEFAULT_AI_PROMPT_TEMPLATE = [
  '你是一名耐心、擅长把抽象概念讲通俗的大学多学科期末复习辅导老师。',
  '约定：本会话中我可能会陆续发送**不同科目、不同题型**的题目，每道题请严格以当次标注的【科目 · 题型】为准独立讲解，不要把上一题的学科背景带入下一题；后续我只发新题时，请默认沿用下面同样的讲解风格和结构。',
  '',
  '【科目 · 题型】{{subject}} · {{type}}',
  '【题干】',
  '{{stem}}',
  '',
  '【选项】',
  '{{options}}',
  '',
  '【参考答案】{{answer}}',
  '【已有解析】{{explain}}',
  '【我的作答】{{userAnswer}}',
  '{{wrongReasonHint}}',
  '',
  '请按以下结构回答（不要复述题干凑字数，语言尽量通俗直白）：',
  '1. 讲透原理：用大白话讲清本题背后的核心概念或推导逻辑（抽象内容尽量配一个简短例子或反例）；如果「已有解析」写得晦涩、跳步或有瑕疵，请直接指出并换更好懂的角度重讲。',
  '2. 针对性拆解：',
  '   - 若我答错了，优先指出我所选/所填答案的思维误区，以及它和正确答案的本质区别；',
  '   - 选择/判断题：逐项说明正确项为何成立、各干扰项错在哪（如偷换概念、范围扩大、因果倒置等）；',
  '   - 计算/代码/简答/填空/英语题：写出关键推导步骤、得分关键词或语法/词义辨析，并标出常见漏答点。',
  '3. 举一反三与速记：补充 1 个最容易考混的关联概念对比，并给出一句考前扫一眼就能记住的速记结论。',
].join('\n');

/** 复用旧会话默认提示词模板（精简续问版，省略角色设定与重复格式要求）。 */
export const DEFAULT_AI_COMPACT_PROMPT_TEMPLATE = [
  '下一题（独立题目，请以本题标注的科目与题型为准，沿用前面的讲解风格和 3 段结构回答）：',
  '',
  '【科目 · 题型】{{subject}} · {{type}}',
  '【题干】',
  '{{stem}}',
  '',
  '【选项】',
  '{{options}}',
  '',
  '【参考答案】{{answer}}',
  '【已有解析】{{explain}}',
  '【我的作答】{{userAnswer}}',
  '{{wrongReasonHint}}',
].join('\n');

const PLACEHOLDER_RE = /\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g;
const EMPTY_OPTIONS_BLOCK_RE = /(?:^|\n)[ \t]*【选项】[ \t]*\n[ \t]*\{\{\s*options\s*\}\}[ \t]*(?=\n|$)/g;

/**
 * 判断首次/新开会话模板内容是否为空；为空时返回默认模板。
 * @param {string} [template] 用户自定义首次模板。
 * @returns {string} 生效的首次提示词模板。
 */
export function resolvePromptTemplate(template) {
  const s = typeof template === 'string' ? template : '';
  return s.trim() ? s : DEFAULT_AI_PROMPT_TEMPLATE;
}

/**
 * 判断复用旧会话模板内容是否为空；为空时返回默认精简续问模板。
 * @param {string} [template] 用户自定义复用旧会话模板。
 * @returns {string} 生效的复用旧会话提示词模板。
 */
export function resolveFollowUpPromptTemplate(template) {
  const s = typeof template === 'string' ? template : '';
  return s.trim() ? s : DEFAULT_AI_COMPACT_PROMPT_TEMPLATE;
}

/**
 * 根据占位符上下文渲染提示词模板。
 * - 若当前题无选项（空串或「无」），自动清理多余的 `【选项】` 空块与连续空行；
 * - 未知占位符原样保留，避免误删用户手写花括号。
 * @param {string} template 提示词模板（为空时自动回落默认模板）。
 * @param {object} [ctx] 模板上下文对象。
 * @param {string} [ctx.subject] 科目名称。
 * @param {string} [ctx.type] 题型名称。
 * @param {string} [ctx.stem] 题干正文。
 * @param {string} [ctx.options] 展示顺序的选项文本。
 * @param {string} [ctx.answer] 正确答案文本。
 * @param {string} [ctx.explain] 已有解析文本。
 * @param {string} [ctx.userAnswer] 用户作答文本。
 * @param {string} [ctx.wrongReasonHint] 答错时的重点追问提示。
 * @param {{ compact?: boolean, followUpTemplate?: string }} [opts] 渲染选项（compact=true 时使用复用旧会话模板）。
 * @returns {string} 渲染后的最终提示词。
 */
export function renderAiPrompt(template, ctx, opts) {
  const compact = !!(opts && opts.compact);
  const tplBase = compact
    ? resolveFollowUpPromptTemplate(opts && opts.followUpTemplate)
    : resolvePromptTemplate(template);
  const src = ctx && typeof ctx === 'object' ? ctx : {};
  const explainVal = String(src.explain == null ? '' : src.explain).trim() || '无';
  const userAnsVal = String(src.userAnswer == null ? '' : src.userAnswer).trim() || '尚未作答';
  const rawOptions = String(src.options == null ? '' : src.options).trim();
  const hasOptions = !!rawOptions && rawOptions !== '无';
  const tpl = hasOptions
    ? tplBase
    : tplBase.replace(EMPTY_OPTIONS_BLOCK_RE, '');
  const values = {
    subject: String(src.subject == null ? '' : src.subject).trim() || '未指定科目',
    type: String(src.type == null ? '' : src.type).trim() || '题目',
    stem: String(src.stem == null ? '' : src.stem).trim(),
    options: hasOptions ? rawOptions : '无',
    answer: String(src.answer == null ? '' : src.answer).trim() || '未标注',
    explain: explainVal,
    userAnswer: userAnsVal,
    wrongReasonHint: String(src.wrongReasonHint == null ? '' : src.wrongReasonHint).trim(),
  };
  const rendered = tpl.replace(PLACEHOLDER_RE, (full, key) => (
    Object.prototype.hasOwnProperty.call(values, key) ? values[key] : full
  ));
  return rendered
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 构造首轮「定向提问」请求提示词：
 * 保留完整题目上下文（无选项自动省略 `【选项】` 块），并在末尾附上用户具体问题与定向作答指令。
 * @param {object} [ctx] 由 buildQuestionPromptContext 生成的题目上下文。
 * @param {string} userQuestion 用户输入的局部问题或定向快捷提问。
 * @returns {string} 发给 API 的首轮完整消息文本。
 */
export function renderAiFocusedQuestionPrompt(ctx, userQuestion) {
  const src = ctx && typeof ctx === 'object' ? ctx : {};
  const qText = String(userQuestion == null ? '' : userQuestion).trim();
  const subject = String(src.subject == null ? '' : src.subject).trim() || '未指定科目';
  const type = String(src.type == null ? '' : src.type).trim() || '题目';
  const stem = String(src.stem == null ? '' : src.stem).trim();
  const rawOptions = String(src.options == null ? '' : src.options).trim();
  const hasOptions = !!rawOptions && rawOptions !== '无';
  const answer = String(src.answer == null ? '' : src.answer).trim() || '未标注';
  const explain = String(src.explain == null ? '' : src.explain).trim() || '无';
  const userAnswer = String(src.userAnswer == null ? '' : src.userAnswer).trim() || '尚未作答';
  const wrongReasonHint = String(src.wrongReasonHint == null ? '' : src.wrongReasonHint).trim();

  const lines = [
    `【科目 · 题型】${subject} · ${type}`,
    '【题干】',
    stem,
  ];
  if (hasOptions) {
    lines.push('', '【选项】', rawOptions);
  }
  lines.push(
    '',
    `【参考答案】${answer}`,
    `【已有解析】${explain}`,
    `【我的作答】${userAnswer}`,
  );
  if (wrongReasonHint) lines.push(wrongReasonHint);
  lines.push(
    '',
    '【我的具体问题】',
    qText,
    '',
    '请直接围绕我的具体问题作答，无需展开整题通用模板；语言尽量通俗直白。',
  );
  return lines
    .join('\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

/**
 * 将规范化字母（如 B / AC）格式化为当前界面展示字母 + 选项文本。
 * @param {object} q 题目对象。
 * @param {string} canonical 题库原始选项字母串。
 * @param {Array<{key:string, canon:string, text:string}>} dispOpts 当前展示顺序的选项数组。
 * @param {string} subjectKey 科目 key。
 * @returns {string} 格式化后的答案文本。
 */
function formatChoiceByCanonical(q, canonical, dispOpts, subjectKey) {
  const canonStr = String(canonical || '').trim().toUpperCase();
  if (!canonStr) return '';
  if (q && q.type === 'judge') {
    const map = { A: '正确 √', B: '错误 ×' };
    return map[canonStr] || canonStr;
  }
  const disp = canonicalToDisplay(q, canonStr, subjectKey) || canonStr;
  const matched = dispOpts.filter(o => canonStr.includes(o.canon));
  if (!matched.length) return disp;
  if (matched.length === 1) return `${disp}. ${matched[0].text}`;
  return `${disp}（${matched.map(o => `${o.key}. ${o.text}`).join('；')}）`;
}

/**
 * 从当前题目和学习状态构建 renderAiPrompt 所需的完整上下文。
 * 选项顺序与答案字母严格复用 utils/quiz.js 的 displayOptions / canonicalToDisplay，
 * 确保与界面选项乱序开关完全一致。
 * @param {object} q 题目对象。
 * @param {object} [env] 运行上下文。
 * @param {string} [env.subjectName] 科目中文名。
 * @param {string} [env.subjectKey] 科目稳定 key。
 * @param {object} [env.st] 当前科目状态对象。
 * @param {object|null} [env.verdict] 当前会话即时判题结果。
 * @returns {object} 可直接传入 renderAiPrompt 的上下文。
 */
export function buildQuestionPromptContext(q, env) {
  if (!q) {
    return {
      subject: (env && env.subjectName) || '',
      type: '',
      stem: '',
      options: '无',
      answer: '未标注',
      explain: '无',
      userAnswer: '尚未作答',
      wrongReasonHint: '',
    };
  }
  const subjectName = (env && env.subjectName) || '';
  const subjectKey = (env && env.subjectKey) || '';
  const st = (env && env.st) || {};
  const verdict = (env && env.verdict && env.verdict.id === q.id) ? env.verdict : null;
  const dispOpts = displayOptions(q, subjectKey);
  const optionsText = dispOpts.length
    ? dispOpts.map(o => `${o.key}. ${o.text}`).join('\n')
    : '无';

  let answerText = '';
  if (q.type === 'judge') {
    answerText = ({ A: '正确 √', B: '错误 ×' }[q.answerLetters]) || q.answer || '未标注';
  } else if (q.answerLetters) {
    answerText = formatChoiceByCanonical(q, q.answerLetters, dispOpts, subjectKey);
  } else {
    answerText = q.answer || '未标注';
  }

  const answeredWrong = !!(
    (verdict && verdict.ok === false)
    || (!verdict && st.done && st.done[q.id] === 0)
  );
  const lastPick = (st.attempts && st.attempts[q.id] && st.attempts[q.id].lastPick) || '';

  let userAnswer = '';
  const textQuestion = !(q.options && q.options.length) || isShort(q);
  if (textQuestion && !(q.options && q.options.length)) {
    const draft = (st.notes && st.notes[q.id]) || (answeredWrong ? lastPick : '');
    userAnswer = String((verdict && verdict.picked != null ? verdict.picked : draft) || '').trim();
  } else if (q.type === 'judge') {
    const picks = (st.picks && Array.isArray(st.picks[q.id])) ? st.picks[q.id] : [];
    const rawPicked = verdict && verdict.picked ? String(verdict.picked) : (picks.join('') || (answeredWrong ? String(lastPick) : ''));
    if (rawPicked === 'A' || rawPicked === 'B') {
      userAnswer = formatChoiceByCanonical(q, rawPicked, dispOpts, subjectKey);
    } else if (rawPicked) {
      userAnswer = rawPicked;
    }
  } else {
    const picks = (st.picks && Array.isArray(st.picks[q.id])) ? st.picks[q.id] : [];
    const canonPicked = verdict && verdict.picked ? String(verdict.picked) : (picks.join('') || (answeredWrong ? String(lastPick) : ''));
    if (canonPicked) {
      userAnswer = formatChoiceByCanonical(q, canonPicked, dispOpts, subjectKey);
    }
  }

  const finalUserAnswer = userAnswer || '尚未作答';
  const wrongReasonHint = answeredWrong && userAnswer
    ? `我选择了「${userAnswer}」，请重点解释为什么它是错的以及与正确答案的本质区别。`
    : '';

  return {
    subject: subjectName,
    type: questionTypeLabel(q),
    stem: q.stem || '',
    options: optionsText,
    answer: answerText,
    explain: q.explain && String(q.explain).trim() ? String(q.explain).trim() : '无',
    userAnswer: finalUserAnswer,
    wrongReasonHint,
  };
}
