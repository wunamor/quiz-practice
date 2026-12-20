#!/usr/bin/env node
// 把各科 数据\questions.json 导入 MySQL 统一题库（subjects / questions），并把旧中文科目记录迁移为稳定 key。
// 用法（在 云端存储 目录，需先 npm install 并配置 .env 或环境变量）：
//   node scripts/import_questions.mjs
// 规则：事务内校验并 upsert；内容 hash 与顺序都未变时跳过；未出现的旧题标记 archived；
//       导入后同步科目统计与 version；旧 quiz_records.subject_key（如 大数据分析）迁移为科目 key。
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLOUD_ROOT = path.resolve(HERE, '..');
const COURSE_ROOT = path.resolve(CLOUD_ROOT, '..');
const REGISTRY_PATH = path.join(COURSE_ROOT, '题目', '_科目索引.json');
const QUESTIONS_ROOT = path.join(COURSE_ROOT, '题目');
const KEY_RE = /^[a-z0-9][a-z0-9-]{0,63}$/;
const CHAPTER_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,31}$/;
const TAG_KEY_RE = /^[a-z0-9][a-z0-9_-]{0,63}$/;
const TYPE_GROUPS = ['single', 'multi', 'judge'];
const LABEL_FILE = '_考纲标签.json';

// 极简 .env 读取：只补齐尚未设置的环境变量，便于本地直接运行脚本。
function loadDotEnv(file) {
  if (!fs.existsSync(file)) return;
  const text = fs.readFileSync(file, 'utf8');
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eq = trimmed.indexOf('=');
    if (eq <= 0) continue;
    const key = trimmed.slice(0, eq).trim();
    let value = trimmed.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}

function typeGroupOf(type) {
  return TYPE_GROUPS.includes(type) ? type : 'short';
}

// 稳定内容 hash：只取影响题目内容/答案/解析/标签的字段，顺序固定。
function contentHashOf(row) {
  const payload = JSON.stringify([
    row.type, row.stem, row.optionsJson, row.answerLetters, row.answer,
    row.answerSource, row.hotCount, row.sourcesJson, row.explainText, row.explainSource,
    row.chapter || '', row.pointsJson || '',
  ]);
  return createHash('sha256').update(payload, 'utf8').digest('hex');
}

// 把 questions.json 里的一道题转成数据库行；字段缺失时抛错，避免脏数据入库。
function buildQuestionRow(subjectKey, raw, index, nowMs) {
  const id = Number(raw && raw.id);
  if (!Number.isInteger(id) || id <= 0 || id > 4294967295) {
    throw new Error(`${subjectKey} 第 ${index + 1} 题 id 不合法：${JSON.stringify(raw && raw.id)}`);
  }
  const uid = raw.uid ? String(raw.uid) : `${subjectKey}:${id}`;
  if (uid !== `${subjectKey}:${id}`) {
    throw new Error(`${subjectKey} 第 ${index + 1} 题 uid 与科目/题号不一致：${uid}`);
  }
  const type = typeof raw.type === 'string' ? raw.type.trim() : '';
  const stem = typeof raw.stem === 'string' ? raw.stem.trim() : '';
  if (!type || !stem) throw new Error(`${subjectKey} 第 ${index + 1} 题缺少 type 或 stem`);
  const options = Array.isArray(raw.options)
    ? raw.options.map(o => ({key: String((o && o.key) || ''), text: String((o && o.text) || '')}))
    : [];
  const sources = Array.isArray(raw.sources) ? raw.sources.map(String) : [];
  const row = {
    subjectKey,
    questionId: id,
    uid,
    seq: index + 1,
    type,
    typeGroup: typeGroupOf(type),
    stem,
    optionsJson: JSON.stringify(options),
    answerLetters: String(raw.answerLetters || ''),
    answer: String(raw.answer || ''),
    answerSource: String(raw.answerSource || ''),
    hotCount: Math.max(0, Number(raw.count) || 0),
    sourcesJson: JSON.stringify(sources),
    explainText: String(raw.explain || ''),
    explainSource: String(raw.explainSource || ''),
    chapter: '',
    pointsJson: null,
    contentHash: '',
    status: 'active',
    updatedAtMs: nowMs,
  };
  row.contentHash = contentHashOf(row);
  return row;
}

// 读取并校验 `<科目目录>/数据/_考纲标签.json`；不存在返回 null。
// 校验项：subjectKey 一致、章节/知识点 key 合法且不重复、知识点属于声明章节、
// questions 与有效题目一一对应、每题 points 非空且都属于主章节。
function readLabels(subject, rows, questionsRoot) {
  const file = path.join(questionsRoot, subject.dir, '数据', LABEL_FILE);
  if (!fs.existsSync(file)) return null;
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`${subject.key} 读取考纲标签失败：${file}：${err.message}`);
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error(`${subject.key} 考纲标签顶层需为 JSON 对象`);
  }
  if (raw.subjectKey !== subject.key) {
    throw new Error(`${subject.key} 考纲标签 subjectKey 不一致：${JSON.stringify(raw.subjectKey)}`);
  }
  const version = Number.isInteger(raw.version) && raw.version > 0 ? raw.version : 1;
  const rawChapters = Array.isArray(raw.chapters) ? raw.chapters : [];
  const chapterKeys = new Set();
  const chapters = [];
  for (let i = 0; i < rawChapters.length; i++) {
    const item = rawChapters[i] && typeof rawChapters[i] === 'object' ? rawChapters[i] : {};
    const key = typeof item.key === 'string' ? item.key.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    if (!CHAPTER_KEY_RE.test(key) || !name) {
      throw new Error(`${subject.key} 考纲标签章节第 ${i + 1} 项不合法`);
    }
    if (chapterKeys.has(key)) throw new Error(`${subject.key} 考纲标签章节 key 重复：${key}`);
    chapterKeys.add(key);
    const order = Number.isFinite(Number(item.order)) ? Number(item.order) : chapters.length + 1;
    chapters.push({key, name, order});
  }
  if (!chapters.length) throw new Error(`${subject.key} 考纲标签缺少有效章节`);
  const rawPoints = Array.isArray(raw.points) ? raw.points : [];
  const pointChapter = new Map();
  const points = [];
  for (let i = 0; i < rawPoints.length; i++) {
    const item = rawPoints[i] && typeof rawPoints[i] === 'object' ? rawPoints[i] : {};
    const key = typeof item.key === 'string' ? item.key.trim() : '';
    const name = typeof item.name === 'string' ? item.name.trim() : '';
    const chapter = typeof item.chapter === 'string' ? item.chapter.trim() : '';
    if (!TAG_KEY_RE.test(key) || !name) {
      throw new Error(`${subject.key} 考纲标签知识点第 ${i + 1} 项不合法`);
    }
    if (pointChapter.has(key)) throw new Error(`${subject.key} 考纲标签知识点 key 重复：${key}`);
    if (!chapterKeys.has(chapter)) {
      throw new Error(`${subject.key} 考纲标签知识点 ${key} 所属章节不存在：${chapter}`);
    }
    pointChapter.set(key, chapter);
    points.push({key, name, chapter});
  }
  if (!points.length) throw new Error(`${subject.key} 考纲标签缺少有效知识点`);

  const qmap = raw.questions;
  if (!qmap || typeof qmap !== 'object' || Array.isArray(qmap)) {
    throw new Error(`${subject.key} 考纲标签 questions 需为以题号为键的对象`);
  }
  const ids = rows.map(row => String(row.questionId));
  const idSet = new Set(ids);
  const missing = ids.filter(id => !(id in qmap));
  const extra = Object.keys(qmap).filter(id => !idSet.has(id));
  if (missing.length) throw new Error(`${subject.key} 考纲标签缺少题目映射：${missing.slice(0, 20).join(', ')}`);
  if (extra.length) throw new Error(`${subject.key} 考纲标签存在多余题目映射：${extra.slice(0, 20).join(', ')}`);
  const tagsById = new Map();
  for (const id of ids) {
    const item = qmap[id];
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw new Error(`${subject.key} 题 ${id} 的考纲标签映射需为对象`);
    }
    const chapter = typeof item.chapter === 'string' ? item.chapter.trim() : '';
    if (!chapterKeys.has(chapter)) {
      throw new Error(`${subject.key} 题 ${id} 引用了未知章节：${chapter}`);
    }
    if (!Array.isArray(item.points) || !item.points.length) {
      throw new Error(`${subject.key} 题 ${id} 缺少知识点`);
    }
    const seen = [];
    for (const rawPoint of item.points) {
      const point = typeof rawPoint === 'string' ? rawPoint.trim() : '';
      if (!pointChapter.has(point)) throw new Error(`${subject.key} 题 ${id} 引用了未知知识点：${rawPoint}`);
      if (pointChapter.get(point) !== chapter) {
        throw new Error(`${subject.key} 题 ${id} 的知识点 ${point} 不属于章节 ${chapter}`);
      }
      if (seen.includes(point)) throw new Error(`${subject.key} 题 ${id} 的知识点重复：${point}`);
      seen.push(point);
    }
    tagsById.set(id, {chapter, points: seen});
  }
  return {catalog: {version, chapters, points}, byId: tagsById};
}

// 读取某科题库；文件不存在时返回 null（planned 科目或尚未构建的科目）。
function readBank(subject, nowMs, questionsRoot) {
  questionsRoot = questionsRoot || QUESTIONS_ROOT;
  const file = path.join(questionsRoot, subject.dir, '数据', 'questions.json');
  if (!fs.existsSync(file)) return null;
  let obj;
  try {
    obj = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`读取题库失败 ${file}：${err.message}`);
  }
  const questions = Array.isArray(obj && obj.questions) ? obj.questions : [];
  if (!questions.length) return {rows: [], tags: null};
  const seen = new Set();
  const rows = questions.map((raw, index) => {
    const row = buildQuestionRow(subject.key, raw, index, nowMs);
    if (seen.has(row.questionId)) throw new Error(`${subject.key} 题号重复：${row.questionId}`);
    seen.add(row.questionId);
    return row;
  });
  const labels = readLabels(subject, rows, questionsRoot);
  if (labels) {
    for (const row of rows) {
      const tag = labels.byId.get(String(row.questionId));
      row.chapter = tag.chapter;
      row.pointsJson = JSON.stringify(tag.points);
      row.contentHash = contentHashOf(row);
    }
  }
  return {rows, tags: labels ? labels.catalog : null};
}

// 可注入 repository 的导入主流程（测试用内存仓库，线上脚本用 MySQL 仓库）。
export async function importBanks(opts) {
  const repository = opts.repository;
  const registryPath = opts.registryPath || REGISTRY_PATH;
  const questionsRoot = opts.questionsRoot || QUESTIONS_ROOT;
  const now = opts.now || (() => Date.now());
  const log = opts.log || (() => {});
  if (!fs.existsSync(registryPath)) throw new Error(`缺少科目注册表：${registryPath}`);
  const registry = JSON.parse(fs.readFileSync(registryPath, 'utf8').replace(/^\uFEFF/, ''));
  const subjects = Array.isArray(registry && registry.subjects) ? registry.subjects : [];
  const nowMs = Math.max(0, Math.round(Number(now()) || Date.now()));
  const summary = [];

  await repository.withTransaction(async tx => {
    for (let i = 0; i < subjects.length; i++) {
      const item = subjects[i] || {};
      const key = String(item.key || '').trim();
      const name = String(item.name || '').trim();
      const dir = String(item.dir || '').trim();
      const status = ['active', 'planned', 'archived'].includes(item.status) ? item.status : 'planned';
      const order = Number.isInteger(Number(item.order)) ? Number(item.order) : (i + 1) * 10;
      if (!KEY_RE.test(key) || !name || !dir || /[\\/]|\.\./.test(dir)) {
        throw new Error(`科目注册表第 ${i + 1} 条不合法：${JSON.stringify(item)}`);
      }
      const bank = status === 'active' ? readBank({key, name, dir}, nowMs, questionsRoot) : null;
      const activeRows = bank ? bank.rows : [];
      const bankTags = bank ? bank.tags : null;
      const existingRows = await tx.listQuestionsForImport(key);
      const existingById = new Map(existingRows.map(r => [r.question_id, r]));
      const existingSubject = await tx.getSubject(key);

      // questions.subject_key 有外键指向 subjects；新科目先插入占位行，题目写完后再更新完整汇总。
      if (!existingSubject) {
        await tx.upsertSubject({
          subjectKey: key, name, dirName: dir, sortOrder: order, status,
          questionCount: 0, singleCount: 0, multiCount: 0, judgeCount: 0, shortCount: 0, hotCount: 0,
          version: 0, tags: null, updatedAtMs: nowMs,
        });
      }

      let inserted = 0, updated = 0, skipped = 0, archived = 0;
      const keepIds = [];
      for (const row of activeRows) {
        keepIds.push(row.questionId);
        const prev = existingById.get(row.questionId);
        if (prev && prev.status === 'active' && prev.uid === row.uid && prev.seq === row.seq
            && prev.content_hash === row.contentHash) {
          skipped += 1;
          continue;
        }
        await tx.upsertQuestion(row);
        if (prev) updated += 1; else inserted += 1;
      }
      archived = await tx.archiveQuestions(key, keepIds, nowMs);

      const counts = {single: 0, multi: 0, judge: 0, short: 0};
      let hotCount = 0;
      for (const row of activeRows) {
        counts[row.typeGroup] = (counts[row.typeGroup] || 0) + 1;
        if (row.hotCount > 1) hotCount += 1;
      }
      const changed = inserted + updated + archived > 0;
      const tagsChanged = JSON.stringify(existingSubject ? existingSubject.tags || null : null)
        !== JSON.stringify(bankTags);
      const summaryRow = {
        subjectKey: key, name, dirName: dir, sortOrder: order, status,
        questionCount: activeRows.length,
        singleCount: counts.single, multiCount: counts.multi,
        judgeCount: counts.judge, shortCount: counts.short,
        hotCount,
        version: (existingSubject ? existingSubject.version : 0)
          + (changed || tagsChanged || !existingSubject ? 1 : 0),
        tags: bankTags,
        updatedAtMs: nowMs,
      };
      const metaChanged = !existingSubject
        || existingSubject.name !== summaryRow.name
        || existingSubject.dir_name !== summaryRow.dirName
        || existingSubject.sort_order !== summaryRow.sortOrder
        || existingSubject.status !== summaryRow.status
        || existingSubject.question_count !== summaryRow.questionCount
        || existingSubject.single_count !== summaryRow.singleCount
        || existingSubject.multi_count !== summaryRow.multiCount
        || existingSubject.judge_count !== summaryRow.judgeCount
        || existingSubject.short_count !== summaryRow.shortCount
        || existingSubject.hot_count !== summaryRow.hotCount
        || tagsChanged;
      if (changed || metaChanged) {
        await tx.upsertSubject(summaryRow);
      } else {
        summaryRow.version = existingSubject.version;
        summaryRow.updatedAtMs = existingSubject.updated_at_ms;
      }
      // 旧中文科目键学习记录迁移为稳定 key；新旧并存时保留新键。
      let recordMoved = 0, recordDeleted = 0;
      if (name !== key) {
        const migration = await tx.migrateRecordKeys(name, key);
        recordMoved = migration.moved;
        recordDeleted = migration.deleted;
      }
      summary.push({
        key, name, status, bankFound: bank !== null, total: activeRows.length,
        inserted, updated, skipped, archived, version: summaryRow.version,
        tagChapters: bankTags ? bankTags.chapters.length : 0,
        tagPoints: bankTags ? bankTags.points.length : 0,
        recordMoved, recordDeleted,
      });
      log(`[${key}] ${name}：active=${status === 'active' ? '是' : '否'} 题库 ${activeRows.length} 题，`
        + `新增 ${inserted} / 更新 ${updated} / 跳过 ${skipped} / 归档 ${archived}，`
        + `标签 ${bankTags ? `${bankTags.chapters.length} 章 ${bankTags.points.length} 知识点` : '无'}，`
        + `version=${summaryRow.version}，旧记录迁移 ${recordMoved} 条（清理冲突 ${recordDeleted} 条）`);
    }
  });

  return {summary, totals: summary.reduce((acc, s) => {
    acc.inserted += s.inserted; acc.updated += s.updated; acc.skipped += s.skipped;
    acc.archived += s.archived; acc.recordMoved += s.recordMoved;
    return acc;
  }, {inserted: 0, updated: 0, skipped: 0, archived: 0, recordMoved: 0})};
}

async function main() {
  loadDotEnv(path.join(CLOUD_ROOT, '.env'));
  const { getPool, resetPool } = await import('../lib/db.js');
  const { createMySqlRepository } = await import('../lib/repository.js');
  const pool = await getPool(process.env);
  try {
    const repository = createMySqlRepository(pool);
    const result = await importBanks({repository, log: line => console.log(line)});
    const t = result.totals;
    console.log(`\n导入完成：新增 ${t.inserted}，更新 ${t.updated}，跳过 ${t.skipped}，归档 ${t.archived}，`
      + `旧学习记录迁移 ${t.recordMoved} 条。`);
  } finally {
    await resetPool();
  }
}

const isDirectRun = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirectRun) {
  main().catch(err => {
    console.error('导入失败：' + (err && err.message ? err.message : err));
    process.exitCode = 1;
  });
}
