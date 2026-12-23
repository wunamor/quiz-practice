// 桌面端界面显示配置：模块清单、精简版预设与有效配置计算。
import { UI_MODULE_KEYS } from './constants.js';

export const UI_MODULE_DEFS = [
  {group: '顶栏', key: 'search', label: '搜索框'},
  {group: '顶栏', key: 'saveState', label: '保存状态'},
  {group: '顶栏', key: 'record', label: '记录备份'},
  {group: '顶栏', key: 'cloud', label: '云同步'},
  {group: '顶栏', key: 'progress', label: '进度条'},
  {group: '筛选', key: 'types', label: '题型筛选'},
  {group: '筛选', key: 'collection', label: '题目集合'},
  {group: '筛选', key: 'mode', label: '模式'},
  {group: '筛选', key: 'order', label: '顺序'},
  {group: '筛选', key: 'sort', label: '错题排序'},
  {group: '筛选', key: 'shuffle', label: '重排'},
  {group: '辅助', key: 'wrongTools', label: '错题工具栏'},
  {group: '辅助', key: 'stat', label: '状态统计'},
  {group: '辅助', key: 'shortcutHint', label: '快捷键提示'},
  {group: '上下文', key: 'contextBadges', label: '集合/模式徽章'},
  {group: '上下文', key: 'contextFilter', label: '筛选明细'},
  {group: '题卡', key: 'cardTags', label: '题卡标签'},
  {group: '题卡', key: 'verdict', label: '判题反馈'},
  {group: '题卡', key: 'explain', label: '解析'},
  {group: '题卡', key: 'source', label: '来源行'},
  {group: '题卡', key: 'answerNote', label: '答案来源提示'},
  {group: '题卡', key: 'actions', label: '底部操作按钮'},
];

export const DEFAULT_UI_MODULES = UI_MODULE_KEYS.reduce((o, k) => { o[k] = true; return o; }, {});

function pickModuleBooleans(src, base) {
  const out = Object.assign({}, base);
  if (src && typeof src === 'object') {
    UI_MODULE_KEYS.forEach(k => { if (typeof src[k] === 'boolean') out[k] = src[k]; });
  }
  return out;
}

// 规范化运行时注入的界面配置：缺省精简版，模块默认全开。
export function normalizeUiConfig(raw) {
  raw = raw && typeof raw === 'object' ? raw : {};
  const modules = pickModuleBooleans(raw.modules, DEFAULT_UI_MODULES);
  return {
    compact: raw.compact === undefined ? true : !!raw.compact,
    modules,
    compactModules: pickModuleBooleans(raw.compactModules, modules),
  };
}

export function presetUi(config, compact) {
  return {
    compact: !!compact,
    modules: Object.assign({}, compact ? config.compactModules : config.modules),
  };
}

// 存档里的 st.ui 覆盖运行时预设；未设置时回落到运行时预设。
export function effectiveUiOf(config, savedUi) {
  if (savedUi) {
    const base = presetUi(config, savedUi.compact);
    return {compact: !!savedUi.compact, modules: Object.assign({}, base.modules, savedUi.modules)};
  }
  return presetUi(config, config.compact);
}
