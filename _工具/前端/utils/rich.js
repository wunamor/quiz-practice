// 富文本语法解析：内联代码、围栏代码块与 Python 轻量语法高亮（返回结构化 AST 节点供 Vue 模板渲染）。

// 解析内联反引号代码：`code` -> { type: 'code', text }；其余为 { type: 'text', text }。
export function parseInline(text) {
  const s = String(text == null ? '' : text);
  const out = [];
  let last = 0;
  const re = /`([^`\n]+)`/g;
  let m;
  while ((m = re.exec(s))) {
    if (m.index > last) {
      out.push({ type: 'text', text: s.slice(last, m.index) });
    }
    out.push({ type: 'code', text: m[1] });
    last = m.index + m[0].length;
  }
  if (last < s.length) {
    out.push({ type: 'text', text: s.slice(last) });
  }
  return out;
}

// Python 轻量分词：支持注释、字符串、数字、关键字/内建函数。
export function tokenizeCode(src) {
  const code = String(src == null ? '' : src);
  const re = /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b\d+(?:\.\d+)?\b)|(\b(?:def|class|return|if|elif|else|for|while|in|not|and|or|is|import|from|as|with|try|except|finally|raise|lambda|None|True|False|pass|break|continue|global|nonlocal|assert|yield|async|await|print|len|range|list|dict|set|tuple|int|str|float|bool|input|open|enumerate|zip|map|filter|sum|min|max|sorted|any|all|isinstance|type|self|super|match|case)\b)/g;
  const tokens = [];
  let last = 0;
  let m;
  while ((m = re.exec(code))) {
    if (m.index > last) {
      tokens.push({ kind: '', text: code.slice(last, m.index) });
    }
    const tok = m[0];
    if (m[1]) tokens.push({ kind: 'com', text: tok });
    else if (m[2]) tokens.push({ kind: 'str', text: tok });
    else if (m[3]) tokens.push({ kind: 'num', text: tok });
    else tokens.push({ kind: 'kw', text: tok });
    last = m.index + tok.length;
  }
  if (last < code.length) {
    tokens.push({ kind: '', text: code.slice(last) });
  }
  return tokens;
}

// 解析富文本（题干、解析等）：提取 ```lang ... ``` 代码块与内联文本节点。
export function parseRich(text) {
  const s = String(text == null ? '' : text);
  const blocks = [];
  let last = 0;
  const re = /```[ \t]*([a-zA-Z0-9_+-]*)[ \t]*\r?\n?([\s\S]*?)```/g;
  let m;
  while ((m = re.exec(s))) {
    const textPart = s.slice(last, m.index);
    if (textPart) {
      blocks.push({ type: 'text', nodes: parseInline(textPart) });
    }
    const lang = String(m[1] || '').toLowerCase();
    const code = m[2].replace(/\r\n?/g, '\n').replace(/\n$/, '');
    const isPy = !lang || lang === 'python' || lang === 'py';
    blocks.push({
      type: 'code',
      lang,
      tokens: isPy ? tokenizeCode(code) : null,
      raw: code,
    });
    last = m.index + m[0].length;
  }
  const tail = s.slice(last);
  if (tail || !blocks.length) {
    blocks.push({ type: 'text', nodes: parseInline(tail) });
  }
  return blocks;
}
