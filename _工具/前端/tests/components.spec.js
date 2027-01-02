/**
 * 通用 UI 组件单元测试：
 * - MultiSelectDropdown.vue：收起态 +N 折叠、展开勾选、全选/清空、searchable='auto' 搜索过滤、点外部与 Esc 收起
 * - AnswerAnalysisView.vue：统一渲染参考答案、来源标记（如（AI整理））、答题建议/来源提示、MarkdownView、按 checkMode 联动逐词对照与 readonly 隐藏朗读
 */
import { describe, expect, it } from 'vitest';
import { mount } from '@vue/test-utils';
import { nextTick } from 'vue';
import MultiSelectDropdown from '../components/MultiSelectDropdown.vue';
import AnswerAnalysisView from '../components/AnswerAnalysisView.vue';

describe('MultiSelectDropdown.vue', () => {
  const fourOpts = [
    { value: 'wrongRemain', label: '剩余错题' },
    { value: 'remain', label: '剩余题' },
    { value: 'all', label: '全部题目' },
    { value: 'wrong', label: '错题' },
  ];

  it('未选展示 placeholder，收起态按 maxVisibleTags 显示胶囊并折叠 +N', () => {
    const emptyWrap = mount(MultiSelectDropdown, {
      props: { modelValue: [], options: fourOpts, placeholder: '未选择集合' },
    });
    expect(emptyWrap.find('.msd-placeholder').text()).toBe('未选择集合');
    expect(emptyWrap.findAll('.msd-tag')).toHaveLength(0);

    const manyWrap = mount(MultiSelectDropdown, {
      props: { modelValue: ['wrongRemain', 'remain', 'all', 'wrong'], options: fourOpts, maxVisibleTags: 2 },
    });
    const tags = manyWrap.findAll('.msd-tag').map(el => el.text());
    expect(tags).toEqual(['剩余错题', '剩余题', '+2']);
  });

  it('支持展开勾选、全选/清空、点外部与 Esc 收起（不冒泡关闭外层弹窗）', async () => {
    const wrapper = mount(MultiSelectDropdown, {
      props: { modelValue: ['wrongRemain'], options: fourOpts, controlId: 'demoMsd' },
      attachTo: document.body,
    });
    // 选项 <= 6 时 searchable='auto' 不显示搜索框
    await wrapper.find('#demoMsd').trigger('click');
    expect(wrapper.find('.msd-panel').exists()).toBe(true);
    expect(wrapper.find('.msd-search').exists()).toBe(false);

    // 勾选「剩余题」
    const remainCb = wrapper.find('input[value="remain"]');
    await remainCb.setValue(true);
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([['wrongRemain', 'remain']]);

    // 全选 / 清空
    await wrapper.find('[data-msd="all"]').trigger('click');
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([['wrongRemain', 'remain', 'all', 'wrong']]);
    await wrapper.find('[data-msd="clear"]').trigger('click');
    expect(wrapper.emitted('update:modelValue').at(-1)).toEqual([[]]);

    // Esc 关闭面板并阻止冒泡
    let bubbled = false;
    const onBubble = () => { bubbled = true; };
    document.addEventListener('keydown', onBubble);
    try {
      const escEv = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true });
      document.dispatchEvent(escEv);
      await nextTick();
      expect(wrapper.find('.msd-panel').exists()).toBe(false);
      expect(bubbled).toBe(false);
    } finally {
      document.removeEventListener('keydown', onBubble);
    }

    // 再次展开后点击外部收起
    await wrapper.find('#demoMsd').trigger('click');
    expect(wrapper.find('.msd-panel').exists()).toBe(true);
    document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    await nextTick();
    expect(wrapper.find('.msd-panel').exists()).toBe(false);
    wrapper.unmount();
  });

  it('选项数超过 6 个时 searchable="auto" 自动显示搜索框并支持关键词过滤', async () => {
    const sevenOpts = Array.from({ length: 7 }, (_, i) => ({
      value: `s${i + 1}`,
      label: i === 6 ? '医学基础' : `科目 ${i + 1}`,
    }));
    const wrapper = mount(MultiSelectDropdown, {
      props: { modelValue: [], options: sevenOpts, searchable: 'auto' },
    });
    await wrapper.find('.msd-trigger').trigger('click');
    const search = wrapper.find('.msd-search');
    expect(search.exists()).toBe(true);
    await search.setValue('医学');
    const items = wrapper.findAll('.msd-option');
    expect(items).toHaveLength(1);
    expect(items[0].text()).toContain('医学基础');
  });

  it('支持自定义展开面板 minWidth/maxWidth 且 maxVisibleTags=1 配合长标签截断样式契约', async () => {
    const longOpts = [
      { value: 'c01', label: '第一章 非常非常长的章节标题用于验证省略号截断效果' },
      { value: 'c02', label: '第二章 另一个章节标题' },
    ];
    const wrapper = mount(MultiSelectDropdown, {
      props: {
        modelValue: ['c01', 'c02'],
        options: longOpts,
        maxVisibleTags: 1,
        panelMinWidth: '280px',
        panelMaxWidth: '380px',
      },
    });
    const tags = wrapper.findAll('.msd-tag').map(el => el.text());
    expect(tags).toEqual(['第一章 非常非常长的章节标题用于验证省略号截断效果', '+1']);
    await wrapper.find('.msd-trigger').trigger('click');
    const styleAttr = wrapper.find('.msd-panel').attributes('style') || '';
    expect(styleAttr).toContain('280px');
    expect(styleAttr).toContain('380px');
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
