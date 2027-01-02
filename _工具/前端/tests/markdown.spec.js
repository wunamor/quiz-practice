/**
 * 公共只读 Markdown AST 解析器与 MarkdownView 组件单元测试：
 * - 块级语法：标题 #～####、段落软换行、围栏代码块（含流式未闭合）、无序/有序列表、引用、分割线、表格
 * - 行内语法：加粗、行内代码、安全链接（仅放行 http/https）
 * - 防误解析：user_id 不变斜体、未闭合 ** 与 ` 保持纯文本、javascript:/data: 危险链接拦截
 * - 静态安全断言：零 v-html
 */
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import MarkdownView from '../components/MarkdownView.vue';
import { parseMarkdownBlocks, parseMarkdownInline, sanitizeMarkdownImageUrl, sanitizeMarkdownUrl } from '../utils/markdownAst.js';

describe('utils/markdownAst', () => {
  it('解析全部常用块级语法（标题/代码/列表/引用/分割线/表格/段落）', () => {
    const md = [
      '# 一级标题',
      '### 三级标题',
      '',
      '第一行',
      '第二行',
      '',
      '- 无序一',
      '* 无序二',
      '• 无序三',
      '',
      '1. 有序一',
      '2. 有序二',
      '',
      '> 引用内容',
      '> 第二行引用',
      '',
      '---',
      '',
      '| 名称 | 说明 |',
      '| --- | --- |',
      '| SQL | 查询语言 |',
      '| Python | **分析**语言 |',
      '',
      '```python',
      'def hi():',
      '    return "ok"',
      '```',
    ].join('\n');

    const blocks = parseMarkdownBlocks(md);
    expect(blocks.map(b => b.type)).toEqual([
      'heading', 'heading', 'paragraph', 'ul', 'ol', 'blockquote', 'hr', 'table', 'code',
    ]);
    expect(blocks[0].level).toBe(1);
    expect(blocks[1].level).toBe(3);
    expect(blocks[2].lines.length).toBe(2);
    expect(blocks[3].items.length).toBe(3);
    expect(blocks[4].items.length).toBe(2);
    expect(blocks[5].lines.length).toBe(2);
    expect(blocks[7].headers.length).toBe(2);
    expect(blocks[7].rows.length).toBe(2);
    expect(blocks[8].lang).toBe('python');
    expect(blocks[8].tokens.some(t => t.kind === 'kw' && t.text === 'def')).toBe(true);
  });

  it('流式未闭合代码块仍可安全解析', () => {
    const blocks = parseMarkdownBlocks('```sql\nSELECT * FROM users');
    expect(blocks.length).toBe(1);
    expect(blocks[0].type).toBe('code');
    expect(blocks[0].lang).toBe('sql');
    expect(blocks[0].raw).toBe('SELECT * FROM users');
  });

  it('防误解析：不解析单下划线 _xxx_ 斜体，未闭合 ** / ` 保持纯文本', () => {
    const nodes = parseMarkdownInline('字段 user_id 与 max_retry_count，乘方 2 ** 3 与未闭合 `code');
    expect(nodes.some(n => n.type === 'code')).toBe(false);
    expect(nodes.some(n => n.type === 'strong')).toBe(false);
    const merged = nodes.map(n => n.text).join('');
    expect(merged).toContain('user_id');
    expect(merged).toContain('max_retry_count');
    expect(merged).toContain('2 ** 3');
    expect(merged).toContain('`code');

    const boldNodes = parseMarkdownInline('请记住 **`SELECT`** 与 **核心概念**');
    expect(boldNodes.filter(n => n.type === 'strong').length).toBe(2);
    expect(boldNodes.find(n => n.type === 'strong').nodes[0]).toEqual({ type: 'code', text: 'SELECT' });
  });

  it('中文与宽松加粗边界：支持 ①**...（RACI） ** 并保留乘方与填空下划线', () => {
    const nodes = parseMarkdownInline('①**立即重新明确分工与责任矩阵（RACI） **：填空 ____，标识 user_id，表达式 2 ** 3 ** 4');
    const strongs = nodes.filter(n => n.type === 'strong');
    expect(strongs.length).toBe(1);
    expect(strongs[0].nodes).toEqual([{ type: 'text', text: '立即重新明确分工与责任矩阵（RACI）' }]);
    const merged = nodes.map(n => (n.type === 'text' ? n.text : '')).join('');
    expect(merged).toContain('①');
    expect(merged).toContain('____');
    expect(merged).toContain('user_id');
    expect(merged).toContain('2 ** 3 ** 4');
  });

  it('安全图片校验：仅放行 http(s) 与站内相对路径，拦截 // 协议相对、mailto:/javascript:/data:/vbscript:/file:/blob:', () => {
    expect(sanitizeMarkdownImageUrl('https://example.com/a.png')).toBe('https://example.com/a.png');
    expect(sanitizeMarkdownImageUrl('./img/demo.png')).toBe('./img/demo.png');
    expect(sanitizeMarkdownImageUrl('/assets/pic.jpg')).toBe('/assets/pic.jpg');
    expect(sanitizeMarkdownImageUrl('assets/pic.webp')).toBe('assets/pic.webp');
    expect(sanitizeMarkdownImageUrl('//evil.com/a.png')).toBe('');
    expect(sanitizeMarkdownImageUrl('/\\evil.com/a.png')).toBe('');
    expect(sanitizeMarkdownImageUrl('mailto:a@example.com')).toBe('');
    expect(sanitizeMarkdownImageUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeMarkdownImageUrl('java\tscript:alert(1)')).toBe('');
    expect(sanitizeMarkdownImageUrl('data:image/svg+xml,<svg/>')).toBe('');
    expect(sanitizeMarkdownImageUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeMarkdownImageUrl('file:///etc/passwd')).toBe('');
    expect(sanitizeMarkdownImageUrl('blob:https://example.com/id')).toBe('');

    const nodes = parseMarkdownInline('图：![示例](./img/a.png) 与 ![坏](javascript:alert(1))');
    expect(nodes.filter(n => n.type === 'image')).toEqual([
      { type: 'image', alt: '示例', src: './img/a.png' },
    ]);
    expect(nodes.some(n => n.type === 'text' && n.text.includes('javascript:alert(1)'))).toBe(true);
  });

  it('危险链接拦截：仅放行 http:/https:/mailto: 及站内相对路径，拦截 // 与危险协议', () => {
    expect(sanitizeMarkdownUrl('https://example.com/docs')).toBe('https://example.com/docs');
    expect(sanitizeMarkdownUrl('http://127.0.0.1:8765/quiz/')).toBe('http://127.0.0.1:8765/quiz/');
    expect(sanitizeMarkdownUrl('mailto:user@example.com')).toBe('mailto:user@example.com');
    expect(sanitizeMarkdownUrl('/quiz/')).toBe('/quiz/');
    expect(sanitizeMarkdownUrl('./guide.md')).toBe('./guide.md');
    expect(sanitizeMarkdownUrl('../index.html')).toBe('../index.html');
    expect(sanitizeMarkdownUrl('#section-1')).toBe('#section-1');
    expect(sanitizeMarkdownUrl('//evil.com/phish')).toBe('');
    expect(sanitizeMarkdownUrl('/\\evil.com/phish')).toBe('');
    expect(sanitizeMarkdownUrl('mailto://evil.com')).toBe('');
    expect(sanitizeMarkdownUrl('javascript:alert(1)')).toBe('');
    expect(sanitizeMarkdownUrl('java\nscript:alert(1)')).toBe('');
    expect(sanitizeMarkdownUrl('data:text/html,<script>alert(1)</script>')).toBe('');
    expect(sanitizeMarkdownUrl('vbscript:msgbox(1)')).toBe('');
    expect(sanitizeMarkdownUrl('file:///etc/passwd')).toBe('');
    expect(sanitizeMarkdownUrl('blob:https://example.com/uuid')).toBe('');

    const nodes = parseMarkdownInline('[安全](https://a.com) 和 [危险](javascript:alert(1))');
    expect(nodes.filter(n => n.type === 'link')).toEqual([
      { type: 'link', text: '安全', href: 'https://a.com' },
    ]);
    expect(nodes.some(n => n.type === 'text' && n.text.includes('javascript:alert(1)'))).toBe(true);
  });
});

describe('MarkdownView.vue 渲染与安全静态断言', () => {
  it('正确渲染各类 Markdown DOM 且支持 compact 模式', () => {
    const wrapper = mount(MarkdownView, {
      props: {
        content: '### 小结\n\n- **重点**：`user_id` 查询\n- [文档](https://example.com)\n- [坏链接](javascript:alert(1))',
        compact: true,
      },
    });
    expect(wrapper.classes()).toContain('md-compact');
    expect(wrapper.find('h3').text()).toBe('小结');
    expect(wrapper.find('strong').text()).toBe('重点');
    expect(wrapper.find('code.inline-code').text()).toBe('user_id');
    const links = wrapper.findAll('a');
    expect(links.length).toBe(1);
    expect(links[0].attributes('href')).toBe('https://example.com');
    expect(links[0].attributes('target')).toBe('_blank');
    expect(links[0].attributes('rel')).toBe('noopener noreferrer');
    expect(wrapper.text()).toContain('[坏链接](javascript:alert(1))');
  });

  it('支持 variant="chat" | "compact" | "inline"、单换行 <br> 与尖括号纯文本转义', () => {
    const inlineWrap = mount(MarkdownView, {
      props: { content: '含 `x` 与 **加粗** 与 <stdio.h>', variant: 'inline' },
    });
    expect(inlineWrap.element.tagName).toBe('SPAN');
    expect(inlineWrap.classes()).toContain('md-inline');
    expect(inlineWrap.find('code.inline-code').text()).toBe('x');
    expect(inlineWrap.find('strong').text()).toBe('加粗');
    expect(inlineWrap.text()).toContain('<stdio.h>');

    const chatWrap = mount(MarkdownView, {
      props: { content: '①第一行\n②第二行\n③第三行', variant: 'chat' },
    });
    expect(chatWrap.classes()).toContain('md-chat');
    expect(chatWrap.findAll('p.md-p br').length).toBe(2);
    expect(chatWrap.text()).toContain('①第一行');
    expect(chatWrap.text()).toContain('③第三行');

    const imgWrap = mount(MarkdownView, {
      props: { content: '![流程图](./assets/flow.png)', variant: 'compact' },
    });
    const img = imgWrap.find('img.md-img');
    expect(img.exists()).toBe(true);
    expect(img.attributes('src')).toBe('./assets/flow.png');
    expect(img.attributes('alt')).toBe('流程图');
  });

  it('有序列表保留起始 start 序号，且 * *Create* 正确解析为列表内斜体不裸露星号', () => {
    const md = [
      '1. 讲透原理',
      '一段补充说明。',
      '2. 针对性拆解',
      '- 子项一',
      '* *Create* 通常造桌子',
      '3. 举一反三',
    ].join('\n');
    const wrap = mount(MarkdownView, { props: { content: md, variant: 'chat' } });
    const ols = wrap.findAll('ol.md-ol');
    expect(ols).toHaveLength(3);
    expect(ols[0].attributes('start')).toBeUndefined();
    expect(ols[1].attributes('start')).toBe('2');
    expect(ols[2].attributes('start')).toBe('3');
    expect(ols[0].text()).toContain('讲透原理');
    expect(ols[1].text()).toContain('针对性拆解');
    expect(ols[2].text()).toContain('举一反三');

    const ulItems = wrap.findAll('ul.md-ul li');
    expect(ulItems).toHaveLength(2);
    expect(ulItems[1].find('em').text()).toBe('Create');
    expect(ulItems[1].text()).toBe('Create 通常造桌子');
    expect(ulItems[1].text()).not.toContain('*');

    // 防误解析：乘法表达式与未闭合单星号保持纯文本
    const mathNodes = parseMarkdownInline('表达式 2 * 3 * 4，未闭合 foo*bar，粗斜体 ***重点***');
    expect(mathNodes.filter(n => n.type === 'em')).toHaveLength(0);
    expect(mathNodes.find(n => n.type === 'strong').nodes[0]).toEqual({
      type: 'em',
      nodes: [{ type: 'text', text: '重点' }],
    });
    const textJoined = mathNodes.filter(n => n.type === 'text').map(n => n.text).join('');
    expect(textJoined).toContain('2 * 3 * 4');
    expect(textJoined).toContain('foo*bar');
  });

  it('列表内支持缩进嵌套子列表（无序/有序）与缩进引用块，且安全美化常见行内 LaTeX 符号', () => {
    const nestedMd = [
      '-   **易混概念对比**：',
      '  -   *Thanks to*…（多亏）',
      '  *   *Due to*…（因为）',
      '  1.  第一条有序子项',
      '  2.  第二条有序子项',
      '-   **考前速记结论**：',
      '    > **主谓一致莫大意**，复数主语配 are',
    ].join('\n');
    const wrap = mount(MarkdownView, { props: { content: nestedMd, variant: 'chat' } });
    const topItems = wrap.findAll(':scope > ul.md-ul > li');
    expect(topItems).toHaveLength(2);

    // 第 1 项内嵌 ul + ol，斜体正确渲染且无裸露 * / -
    const subUlItems = topItems[0].findAll('ul.md-ul > li');
    expect(subUlItems).toHaveLength(2);
    expect(subUlItems[0].find('em').text()).toBe('Thanks to');
    expect(subUlItems[1].find('em').text()).toBe('Due to');
    expect(subUlItems[0].text()).not.toMatch(/^\s*[-*]/);
    expect(subUlItems[1].text()).not.toMatch(/^\s*[-*]/);

    const subOlItems = topItems[0].findAll('ol.md-ol > li');
    expect(subOlItems).toHaveLength(2);
    expect(subOlItems[0].text()).toBe('第一条有序子项');

    // 第 2 项内嵌 blockquote + strong，无裸露 > 且未被误判为代码块
    const nestedQuote = topItems[1].find('blockquote.md-quote');
    expect(nestedQuote.exists()).toBe(true);
    expect(nestedQuote.find('strong').text()).toBe('主谓一致莫大意');
    expect(nestedQuote.text()).not.toContain('>');
    expect(topItems[1].find('pre.code-block').exists()).toBe(false);

    // 常见行内 LaTeX 符号安全映射为 Unicode，不误伤普通 $ 价格与行内代码
    const symWrap = mount(MarkdownView, {
      props: {
        content: 'effective treatments（复数） $\\rightarrow$ 对应 are；$\\to$ $\\leftarrow$ $\\Rightarrow$ $\\leftrightarrow$ $\\times$ $\\le$ $\\ge$ $\\neq$ $\\approx$；价格 $5 与 $10；代码 `$\\rightarrow$`',
        variant: 'chat',
      },
    });
    const txt = symWrap.text();
    expect(txt).toContain('effective treatments（复数） → 对应 are');
    expect(txt).toContain('→ ← ⇒ ↔ × ≤ ≥ ≠ ≈');
    expect(txt).toContain('价格 $5 与 $10');
    expect(symWrap.find('code.inline-code').text()).toBe('$\\rightarrow$');
  });

  it('Markdown 与接入组件严格零 v-html', () => {
    const files = [
      ['utils', 'markdownAst.js'],
      ['components', 'MarkdownView.vue'],
      ['components', 'AnswerDiffView.vue'],
      ['components', 'AiAskDialog.vue'],
      ['components', 'QuestionPanel.vue'],
      ['components', 'ExamPanel.vue'],
    ];
    files.forEach(parts => {
      const src = readFileSync(path.resolve(process.cwd(), ...parts), 'utf8');
      expect(src).not.toMatch(/v-html\s*=/);
      expect(src).not.toContain('v-html');
    });
  });
});
