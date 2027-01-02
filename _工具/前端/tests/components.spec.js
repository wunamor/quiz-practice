/**
 * 通用 UI 组件单元测试：
 * - SelectDropdown.vue：统一单选（multiple=false）与多选（multiple=true）模式，
 *   含 searchable='auto' 阈值显隐与自动聚焦、空格多关键词 AND 过滤、命中数/无匹配项、分组、
 *   panelMinWidth/panelMaxWidth、全选/清空、键盘 ↑/↓/Enter、Esc 防冒泡与外部点击关闭
 * - AnswerAnalysisView.vue：统一渲染参考答案、来源标记、答题建议/来源提示、MarkdownView、逐词对照与 readonly 隐藏朗读
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import SelectDropdown from '../components/SelectDropdown.vue';
import AnswerAnalysisView from '../components/AnswerAnalysisView.vue';

describe('SelectDropdown.vue — 多选模式 (multiple=true)', () => {
  const fourOpts = [
    { value: 'wrongRemain', label: '剩余错题' },
    { value: 'remain', label: '剩余题' },
    { value: 'all', label: '全部题目' },
    { value: 'wrong', label: '错题' },
  ];

  it('未选展示 placeholder，收起态按 maxVisibleTags 显示胶囊并折叠 +N', () => {
    const emptyWrap = mount(SelectDropdown, {
      props: { multiple: true, modelValue: [], options: fourOpts, placeholder: '未选择集合' },
    });
    expect(emptyWrap.find('.sd-placeholder').text()).toBe('未选择集合');
    expect(emptyWrap.findAll('.sd-tag')).toHaveLength(0);

    const manyWrap = mount(SelectDropdown, {
      props: { multiple: true, modelValue: ['wrongRemain', 'remain', 'all', 'wrong'], options: fourOpts, maxVisibleTags: 2 },
    });
    const tags = manyWrap.findAll('.sd-tag').map(el => el.text());
    expect(tags).toEqual(['剩余错题', '剩余题', '+2']);
  });

  it('支持展开勾选不关面板、全选/清空、点外部与 Esc 收起（不冒泡关闭外层弹窗）', async () => {
    const wrapper = mount(SelectDropdown, {
      props: { multiple: true, modelValue: ['wrongRemain'], options: fourOpts, controlId: 'demoSdMulti' },
      attachTo: document.body,
    });
    await wrapper.find('#demoSdMulti').trigger('click');
    expect(wrapper.find('.sd-panel').exists()).toBe(true);
    expect(wrapper.find('.sd-search').exists()).toBe(false);

    // 勾选「剩余题」后面板保持打开
    const remainCb = wrapper.find('input[value="remain"]');
    await remainCb.setValue(true);
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([['wrongRemain', 'remain']]);
    expect(wrapper.find('.sd-panel').exists()).toBe(true);

    // 全选 / 清空
    await wrapper.find('[data-sd="all"]').trigger('click');
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([['wrongRemain', 'remain', 'all', 'wrong']]);
    await wrapper.find('[data-sd="clear"]').trigger('click');
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([[]]);

    // Esc 关闭面板并阻止冒泡
    let bubbled = false;
    const onBubble = () => { bubbled = true; };
    document.addEventListener('keydown', onBubble);
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await nextTick();
      expect(wrapper.find('.sd-panel').exists()).toBe(false);
      expect(bubbled).toBe(false);
    } finally {
      document.removeEventListener('keydown', onBubble);
    }

    // 再次展开后点击外部收起
    await wrapper.find('#demoSdMulti').trigger('click');
    expect(wrapper.find('.sd-panel').exists()).toBe(true);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await nextTick();
    expect(wrapper.find('.sd-panel').exists()).toBe(false);
    wrapper.unmount();
  });

  it('选项数超过 6 个时 searchable="auto" 自动显示搜索框并支持空格多词 AND 过滤', async () => {
    const sevenOpts = Array.from({ length: 7 }, (_, i) => ({
      value: `s${i + 1}`,
      label: i === 6 ? '医学基础 核心概念' : `科目 ${i + 1}`,
      desc: i === 6 ? '第四章' : '',
    }));
    const wrapper = mount(SelectDropdown, {
      props: { multiple: true, modelValue: [], options: sevenOpts, searchable: 'auto' },
    });
    await wrapper.find('.sd-trigger').trigger('click');
    const search = wrapper.find('.sd-search');
    expect(search.exists()).toBe(true);
    await search.setValue('核心　基础 第四章');
    expect(wrapper.findAll('.sd-option')).toHaveLength(1);
    expect(wrapper.findAll('.sd-option')[0].text()).toContain('医学基础');
  });

  it('支持自定义展开面板 minWidth/maxWidth 且 maxVisibleTags=1 保留完整 title', async () => {
    const longOpts = [
      { value: 'c01', label: '第一章 非常非常长的章节标题用于验证省略号截断效果' },
      { value: 'c02', label: '第二章 另一个章节标题' },
    ];
    const wrapper = mount(SelectDropdown, {
      props: {
        multiple: true,
        modelValue: ['c01', 'c02'],
        options: longOpts,
        maxVisibleTags: 1,
        panelMinWidth: '280px',
        panelMaxWidth: '380px',
      },
    });
    expect(wrapper.findAll('.sd-tag').map(el => el.text())).toEqual([
      '第一章 非常非常长的章节标题用于验证省略号截断效果',
      '+1',
    ]);
    await wrapper.find('.sd-trigger').trigger('click');
    const styleAttr = wrapper.find('.sd-panel').attributes('style') || '';
    expect(styleAttr).toContain('280px');
    expect(styleAttr).toContain('380px');
  });
});

describe('SelectDropdown.vue — 单选模式 (multiple=false)', () => {
  const eightOpts = Array.from({ length: 8 }, (_, i) => ({
    value: `m-${i + 1}`,
    label: `model-${i + 1}`,
  }));
  const nineOpts = [
    { value: '', label: '默认（qwen-flash）' },
    { value: 'qwen-flash', label: 'qwen-flash', group: '通义千问' },
    { value: 'qwen3-max-very-long-model-id-2026-release', label: 'qwen3-max-very-long-model-id-2026-release', group: '通义千问' },
    { value: 'deepseek-v4-flash', label: 'deepseek-v4-flash', group: 'DeepSeek' },
    { value: 'deepseek-r1', label: 'deepseek-r1', group: 'DeepSeek' },
    { value: 'gemini-3.5-flash-lite', label: 'gemini-3.5-flash-lite', group: 'Google' },
    { value: 'gpt-6-luna', label: 'gpt-6-luna', group: 'OpenAI' },
    { value: 'glm-4.7-flash', label: 'glm-4.7-flash', group: '智谱' },
    { value: 'kimi-k3.2-flash', label: 'kimi-k3.2-flash', group: 'Kimi' },
  ];

  it('searchable="auto" 时选项 <= 8 隐藏搜索框，> 8 自动展示并自动聚焦', async () => {
    const smallWrap = mount(SelectDropdown, {
      props: { modelValue: 'm-1', options: eightOpts, searchable: 'auto' },
      attachTo: document.body,
    });
    await smallWrap.find('.sd-trigger').trigger('click');
    expect(smallWrap.find('.sd-panel').exists()).toBe(true);
    expect(smallWrap.find('.sd-search').exists()).toBe(false);
    smallWrap.unmount();

    const bigWrap = mount(SelectDropdown, {
      props: { modelValue: '', options: nineOpts, searchable: 'auto' },
      attachTo: document.body,
    });
    await bigWrap.find('.sd-trigger').trigger('click');
    await nextTick();
    const search = bigWrap.find('.sd-search');
    expect(search.exists()).toBe(true);
    expect(document.activeElement).toBe(search.element);
    expect(bigWrap.find('.sd-meta').text()).toBe('共 9 项');
    expect(bigWrap.find('.sd-label').text()).toBe('默认（qwen-flash）');
    expect(bigWrap.find('.sd-label').classes()).not.toContain('is-placeholder');
    bigWrap.unmount();
  });

  it('支持空格/全角空格多词 AND 过滤、命中数/无匹配项提示、分组与 panelMinWidth/panelMaxWidth', async () => {
    const wrapper = mount(SelectDropdown, {
      props: {
        modelValue: 'qwen3-max-very-long-model-id-2026-release',
        options: nineOpts,
        panelMinWidth: '300px',
        panelMaxWidth: '460px',
      },
      attachTo: document.body,
    });
    await wrapper.find('.sd-trigger').trigger('click');
    const styleAttr = wrapper.find('.sd-panel').attributes('style') || '';
    expect(styleAttr).toContain('300px');
    expect(styleAttr).toContain('460px');
    expect(wrapper.findAll('.sd-group-label').map(g => g.text())).toEqual(['通义千问', 'DeepSeek', 'Google', 'OpenAI', '智谱', 'Kimi']);

    const search = wrapper.find('.sd-search');
    await search.setValue('   　 ');
    expect(wrapper.findAll('.sd-option')).toHaveLength(9);
    expect(wrapper.find('.sd-meta').text()).toBe('共 9 项');

    await search.setValue('qwen flash');
    expect(wrapper.findAll('.sd-option').map(o => o.attributes('data-value'))).toEqual(['', 'qwen-flash']);
    expect(wrapper.find('.sd-meta').text()).toBe('命中 2 / 9');

    await search.setValue('RELEASE　qwen3');
    expect(wrapper.findAll('.sd-option').map(o => o.attributes('data-value'))).toEqual(['qwen3-max-very-long-model-id-2026-release']);

    await search.setValue('no-such-model-xyz');
    expect(wrapper.findAll('.sd-option')).toHaveLength(0);
    expect(wrapper.find('.sd-empty').text()).toBe('无匹配项');
    expect(wrapper.find('.sd-meta').text()).toBe('0 项匹配');

    await wrapper.find('.sd-search-clear').trigger('click');
    expect(wrapper.findAll('.sd-option')).toHaveLength(9);
    wrapper.unmount();
  });

  it('支持点击选中即关闭回传 v-model、键盘 ↑/↓/Enter 导航、Esc 防冒泡与外部点击关闭', async () => {
    const wrapper = mount(SelectDropdown, {
      props: { modelValue: 'qwen-flash', options: nineOpts, controlId: 'demoSdSingle' },
      attachTo: document.body,
    });

    await wrapper.find('#demoSdSingle').trigger('click');
    await wrapper.find('.sd-option[data-value="gpt-6-luna"]').trigger('click');
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual(['gpt-6-luna']);
    expect(wrapper.emitted('change').at(-1)).toEqual(['gpt-6-luna']);
    expect(wrapper.find('.sd-panel').exists()).toBe(false);

    await wrapper.find('#demoSdSingle').trigger('click');
    await nextTick();
    const search = wrapper.find('.sd-search');
    await search.setValue('deepseek');
    await nextTick();
    expect(wrapper.findAll('.sd-option.is-active')[0].attributes('data-value')).toBe('deepseek-v4-flash');
    await search.trigger('keydown', { key: 'ArrowDown' });
    expect(wrapper.findAll('.sd-option.is-active')[0].attributes('data-value')).toBe('deepseek-r1');
    await search.trigger('keydown', { key: 'ArrowUp' });
    expect(wrapper.findAll('.sd-option.is-active')[0].attributes('data-value')).toBe('deepseek-v4-flash');
    await search.trigger('keydown', { key: 'Enter' });
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual(['deepseek-v4-flash']);
    expect(wrapper.find('.sd-panel').exists()).toBe(false);

    await wrapper.find('#demoSdSingle').trigger('click');
    let bubbled = false;
    const onBubble = () => { bubbled = true; };
    document.addEventListener('keydown', onBubble);
    try {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
      await nextTick();
      expect(wrapper.find('.sd-panel').exists()).toBe(false);
      expect(bubbled).toBe(false);
    } finally {
      document.removeEventListener('keydown', onBubble);
    }

    await wrapper.find('#demoSdSingle').trigger('click');
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await nextTick();
    expect(wrapper.find('.sd-panel').exists()).toBe(false);
    wrapper.unmount();
  });

  it('searchable 布尔显式控制与触发框 title 保留完整文本', async () => {
    const wrapper = mount(SelectDropdown, {
      props: { modelValue: 'm-1', options: eightOpts.slice(0, 3), searchable: true },
      attachTo: document.body,
    });
    expect(wrapper.find('.sd-trigger').attributes('title')).toBe('model-1');
    await wrapper.find('.sd-trigger').trigger('click');
    expect(wrapper.find('.sd-search').exists()).toBe(true);
    wrapper.unmount();

    const noSearchWrap = mount(SelectDropdown, {
      props: { modelValue: '', options: nineOpts, searchable: false },
      attachTo: document.body,
    });
    await noSearchWrap.find('.sd-trigger').trigger('click');
    expect(noSearchWrap.find('.sd-search').exists()).toBe(false);
    noSearchWrap.unmount();
  });
});

describe('AnswerAnalysisView.vue', () => {
  const sampleDiff = {
    exact: false,
    matched: 2,
    total: 3,
    mode: 'lenient',
    modeName: '宽松模式',
    userTokens: [{ text: 'good', kind: 'eq', space: '' }, { text: 'job', kind: 'eq', space: ' ' }],
    refTokens: [
      { text: 'good', kind: 'eq', space: '' },
      { text: 'work', kind: 'ins', space: ' ' },
      { text: 'job', kind: 'eq', space: ' ' },
    ],
  };

  it('主答题页完整态保留朗读按钮并输出解析来源、来源行与答题提示', async () => {
    const wrapper = mount(AnswerAnalysisView, {
      props: {
        answerText: 'Good work job',
        explainText: '**答题建议**：注意固定搭配。',
        explainSourceText: '（AI整理）',
        sources: '作业-01',
        note: '⚠ 该答案取自作业作答记录，若作业被判错请以课本为准',
        speechText: 'Good work job',
        speechId: 'ans:1',
        isSpeaking: false,
        compact: false,
        readonly: false,
      },
    });
    expect(wrapper.text()).toContain('解析（AI整理）：');
    expect(wrapper.text()).toContain('答题建议');
    expect(wrapper.text()).toContain('来源：作业-01');
    expect(wrapper.text()).toContain('该答案取自作业作答记录');
    expect(wrapper.find('[data-a="speak-ans"]').exists()).toBe(true);
    await wrapper.find('[data-a="speak-ans"]').trigger('click');
    expect(wrapper.emitted('speak')).toEqual([['ans:1', 'Good work job']]);
  });

  it('紧凑只读态（AI 右侧面板）按 checkMode 联动逐词对照并完整展示来源与提示', () => {
    const onWrap = mount(AnswerAnalysisView, {
      props: {
        compact: true,
        readonly: true,
        showDiffInAnswer: true,
        showUserAnswer: true,
        answerLabel: '参考答案',
        answerText: 'Good work job',
        userAnswer: 'good job',
        hasUserAnswer: true,
        answerDiff: sampleDiff,
        diffHeader: '逐词对照（宽松模式 · 命中 2 / 3）',
        checkMode: 'loose',
        explainText: '**答题建议**：逐词检查漏词。',
        explainSourceText: '（AI整理）',
        sources: '作业-02',
        note: 'ℹ 该答案由人工核对补充，原页没有教师标准答案',
        speechText: 'Good work job',
      },
    });
    expect(onWrap.find('[data-ui="aiAnswerDiff"]').exists()).toBe(true);
    expect(onWrap.find('[data-a="speak-ans"]').exists()).toBe(false);
    expect(onWrap.text()).toContain('解析（AI整理）：');
    expect(onWrap.text()).toContain('答题建议');
    expect(onWrap.text()).toContain('来源：作业-02');
    expect(onWrap.text()).toContain('该答案由人工核对补充');

    const offWrap = mount(AnswerAnalysisView, {
      props: {
        compact: true,
        readonly: true,
        showDiffInAnswer: true,
        showUserAnswer: true,
        answerLabel: '参考答案',
        answerText: 'Good work job',
        userAnswer: 'good job',
        hasUserAnswer: true,
        answerDiff: sampleDiff,
        checkMode: 'off',
        explainText: '**答题建议**：自行核对要点。',
        explainSourceText: '（AI整理）',
        note: 'ℹ 该答案由人工核对补充，原页没有教师标准答案',
      },
    });
    expect(offWrap.find('[data-ui="aiAnswerDiff"]').exists()).toBe(false);
    expect(offWrap.text()).toContain('参考答案：Good work job');
    expect(offWrap.text()).toContain('我的作答：good job');
    expect(offWrap.text()).toContain('解析（AI整理）：');
    expect(offWrap.text()).toContain('答题建议');
  });
});
