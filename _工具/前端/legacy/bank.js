// 题库模块：只管题目数据与按题型归类，不依赖任何存储实现。
// 生成页面时由 build_quiz.py 注入题库 JSON，并把本文件内联进 HTML。
(function (global) {
  'use strict';

  const BANK = @@DATA@@;
  const isShort = q => !['single', 'multi', 'judge'].includes(q.type);
  const typeGroup = q => isShort(q) ? 'short' : q.type;

  global.QuizBank = {
    // 全量题目列表（只读使用，调用方不要直接修改）
    list: BANK,
    // 按题目 id 查找，找不到返回 null
    find: id => BANK.find(q => q.id === id) || null,
    isShort,
    typeGroup,
    // 按界面分组统计题量：single / multi / judge / short
    counts() {
      const counts = {single: 0, multi: 0, judge: 0, short: 0};
      BANK.forEach(q => { counts[typeGroup(q)] = (counts[typeGroup(q)] || 0) + 1; });
      return counts;
    },
    // 出现次数 ≥2 的高频题数量，用于统计展示
    hotCount: () => BANK.filter(q => q.count > 1).length,
  };
})(typeof window !== 'undefined' ? window : globalThis);
