/**
 * 多关键词搜索匹配工具与接入点（题干搜索、知识点/章节搜索）单元测试。
 */
import { afterEach, describe, expect, it } from 'vitest';
import { matchesKeywords, tokenizeQuery } from '../utils/searchMatch.js';
import { useBankStore } from '../stores/bank.js';
import { useFiltersStore } from '../stores/filters.js';
import { useTagsStore } from '../stores/tags.js';
import { useCatalogStore } from '../stores/catalog.js';
import { useQuizStore } from '../stores/quiz.js';
import { setupApp, settle } from './helpers/harness.js';
import { makeQuestion } from './helpers/fakeApi.js';

let env = null;

afterEach(() => {
  if (env) {
    env.restore();
    env = null;
  }
});

describe('utils/searchMatch', () => {
  it('tokenizeQuery 处理空串、纯空格、多半角/全角空格与大小写归一化', () => {
    expect(tokenizeQuery('')).toEqual([]);
    expect(tokenizeQuery(null)).toEqual([]);
    expect(tokenizeQuery(undefined)).toEqual([]);
    expect(tokenizeQuery('   \t\n　　  ')).toEqual([]);
    expect(tokenizeQuery('Qwen')).toEqual(['qwen']);
    expect(tokenizeQuery('  Qwen3   FLASH　1214\tPRO ')).toEqual(['qwen3', 'flash', '1214', 'pro']);
  });

  it('matchesKeywords 支持空查询放行、单/多词顺序无关 AND、大小写不敏感与多字段数组匹配', () => {
    expect(matchesKeywords('qwen3-flash-2026', '')).toBe(true);
    expect(matchesKeywords('qwen3-flash-2026', '   　  ')).toBe(true);
    expect(matchesKeywords('Qwen3-Max-Preview', 'qwen3')).toBe(true);
    expect(matchesKeywords('Qwen3-Max-Preview', 'MAX qwen3')).toBe(true);
    expect(matchesKeywords('Qwen3-Max-Preview', 'preview　MAX')).toBe(true);
    expect(matchesKeywords('Qwen3-Max-Preview', 'qwen3 flash')).toBe(false);

    // 多字段数组匹配：词元分散在不同字段同样命中
    expect(matchesKeywords(['DeepSeek V4', 'deepseek-v4-1214', '国产模型'], '1214 deepseek')).toBe(true);
    expect(matchesKeywords(['DeepSeek V4', 'deepseek-v4-1214', '国产模型'], '国产 1214')).toBe(true);
    expect(matchesKeywords(['DeepSeek V4', 'deepseek-v4-1214'], '国产 1214')).toBe(false);
    expect(matchesKeywords([null, undefined, ''], 'foo')).toBe(false);
    expect(matchesKeywords([], 'foo')).toBe(false);
  });
});

describe('题干与知识点/章节多关键词 AND 搜索集成', () => {
  it('bank.poolList 支持题干空格多词、顺序无关、不区分大小写过滤', () => {
    env = setupApp({
      questions: [
        makeQuestion(1, { stem: 'Python 中使用 Pandas 进行数据清洗与分组聚合' }),
        makeQuestion(2, { stem: 'SQL 中使用 GROUP BY 实现分组查询' }),
        makeQuestion(3, { stem: 'Pandas 的 DataFrame 支持缺失值填充' }),
      ],
    });
    const bank = useBankStore();
    const filters = useFiltersStore();
    bank.bank.items = [
      makeQuestion(1, { stem: 'Python 中使用 Pandas 进行数据清洗与分组聚合' }),
      makeQuestion(2, { stem: 'SQL 中使用 GROUP BY 实现分组查询' }),
      makeQuestion(3, { stem: 'Pandas 的 DataFrame 支持缺失值填充' }),
    ];

    filters.kw = '分组 pandas';
    expect(bank.poolList.map(q => q.id)).toEqual([1]);

    filters.kw = 'DATAFRAME　pandas';
    expect(bank.poolList.map(q => q.id)).toEqual([3]);

    filters.kw = '   　 ';
    expect(bank.poolList.map(q => q.id)).toEqual([1, 2, 3]);
  });

  it('tags.pointGroups 支持知识点名称与所属章节跨字段空格多词匹配', () => {
    env = setupApp({
      questions: [makeQuestion(1)],
    });
    const catalog = useCatalogStore();
    const filters = useFiltersStore();
    const tags = useTagsStore();
    tags.tagCatalogs[catalog.activeKey] = {
      chapters: [
        { key: 'ch1', name: '第一章 项目范围管理' },
        { key: 'ch2', name: '第二章 项目进度管理' },
      ],
      points: [
        { key: 'p1', name: 'WBS 工作分解结构', chapter: 'ch1' },
        { key: 'p2', name: '关键路径法 CPM', chapter: 'ch2' },
        { key: 'p3', name: '甘特图与里程碑', chapter: 'ch2' },
      ],
      questions: {
        1: { chapter: 'ch1', points: ['p1'] },
        2: { chapter: 'ch2', points: ['p2'] },
        3: { chapter: 'ch2', points: ['p3'] },
      },
    };

    filters.pointSearch = 'cpm 第二章';
    expect(tags.pointGroups.groups.map(g => g.name)).toEqual(['关键路径法 CPM']);

    filters.pointSearch = '范围　wbs';
    expect(tags.pointGroups.groups.map(g => g.name)).toEqual(['WBS 工作分解结构']);

    filters.pointSearch = '第一章 cpm';
    expect(tags.pointGroups.groups).toEqual([]);
  });

  it('顶部搜索题干输入「公司 职责」通过分页 API 与本地池均可正确命中同时含两词的题目', async () => {
    env = setupApp({
      questions: [
        makeQuestion(1, { stem: '关于项目管理办公室的职责，以下说法正确的是' }),
        makeQuestion(2, { stem: '某公司正在规划新的研发部门并明确其核心职责' }),
        makeQuestion(3, { stem: '公司股东大会的议事规则包括哪些内容' }),
      ],
    });
    const quiz = useQuizStore();
    await quiz.bootstrap();
    await settle();

    quiz.setKeyword('公司 职责');
    await settle();
    expect(quiz.poolList.map(q => q.id)).toEqual([2]);

    quiz.setKeyword('职责　公司');
    await settle();
    expect(quiz.poolList.map(q => q.id)).toEqual([2]);
  });
});
