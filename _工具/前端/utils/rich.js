// 富文本渲染：HTML 转义、内联 code、围栏代码块与 Python 轻量高亮。
export function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

export function highlightCode(src) {
  const code = String(src == null ? '' : src);
  const re = /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*')|(\b\d+(?:\.\d+)?\b)|(\b(?:def|class|return|if|elif|else|for|while|in|not|and|or|is|import|from|as|with|try|except|finally|raise|lambda|None|True|False|pass|break|continue|global|nonlocal|assert|yield|async|await|print|len|range|list|dict|set|tuple|int|str|float|bool|input|open|enumerate|zip|map|filter|sum|min|max|sorted|any|all|isinstance|type|self|super|match|case)\b)/g;
  let out = '', last = 0, m;
  while ((m = re.exec(code))) {
    out += esc(code.slice(last, m.index));
    const tok = m[0];
    if (m[1]) out += `<span class="tok-com">${esc(tok)}</span>`;
    else if (m[2]) out += `<span class="tok-str">${esc(tok)}</span>`;
    else if (m[3]) out += `<span class="tok-num">${esc(tok)}</span>`;
    else out += `<span class="tok-kw">${esc(tok)}</span>`;
    last = m.index + tok.length;
  }
  out += esc(code.slice(last));
  return out;
}

export function renderInlineText(text) {
  const s = String(text == null ? '' : text);
  let out = '', last = 0, m;
  const re = /`([^`\n]+)`/g;
  while ((m = re.exec(s))) {
    out += esc(s.slice(last, m.index));
    out += `<code class="inline-code">${esc(m[1])}</code>`;
    last = m.index + m[0].length;
  }
  out += esc(s.slice(last));
  return out;
}

export function renderRichText(text) {
  const s = String(text == null ? '' : text);
  let out = '', last = 0, m;
  const re = /```[ \t]*([a-zA-Z0-9_+-]*)[ \t]*\r?\n?([\s\S]*?)```/g;
  while ((m = re.exec(s))) {
    out += renderInlineText(s.slice(last, m.index));
    const lang = String(m[1] || '').toLowerCase();
    const code = m[2].replace(/\r\n?/g, '\n').replace(/\n$/, '');
    const isPy = !lang || lang === 'python' || lang === 'py';
    const body = isPy ? highlightCode(code) : esc(code);
    out += `<pre class="code-block"${lang ? ` data-lang="${esc(lang)}"` : ''}><code>${body}</code></pre>`;
    last = m.index + m[0].length;
  }
  out += renderInlineText(s.slice(last));
  return out;
}
