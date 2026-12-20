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
const TYPE_GROUPS = ['single', 'multi', 'judge'];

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

// 稳定内容 hash：只取影响题目内容/答案/解析的字段，顺序固定。
function contentHashOf(row) {
  const payload = JSON.stringify([
    row.type, row.stem, row.optionsJson, row.answerLetters, row.answer,
    row.answerSource, row.hotCount, row.sourcesJson, row.explainText, row.explainSource,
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
    contentHash: '',
    status: 'active',
    updatedAtMs: nowMs,
  };
  row.contentHash = contentHashOf(row);
  return row;
}

// 读取某科题库；文件不存在时返回 null（planned 科目或尚未构建的科目）。
function readBank(subject, nowMs) {
  const file = path.join(QUESTIONS_ROOT, subject.dir, '数据', 'questions.json');
  if (!fs.existsSync(file)) return null;
  let obj;
  try {
    obj = JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
  } catch (err) {
    throw new Error(`读取题库失败 ${file}：${err.message}`);
  }
  const questions = Array.isArray(obj && obj.questions) ? obj.questions : [];
  if (!questions.length) return [];
  const seen = new Set();
  const rows = questions.map((raw, index) => {
    const row = buildQuestionRow(subject.key, raw, index, nowMs);
    if (seen.has(row.questionId)) throw new Error(`${subject.key} 题号重复：${row.questionId}`);
    seen.add(row.questionId);
    return row;
  });
  return rows;
}

// 可注入 repository 的导入主流程（测试用内存仓库，线上脚本用 MySQL 仓库）。
export async function importBanks(opts) {
  const repository = opts.repository;
  const registryPath = opts.registryPath || REGISTRY_PATH;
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
      const rows = status === 'active' ? readBank({key, name, dir}, nowMs) : null;
      const activeRows = rows || [];
      const existingRows = await tx.listQuestionsForImport(key);
      const existingById = new Map(existingRows.map(r => [r.question_id, r]));
      const existingSubject = await tx.getSubject(key);

      // questions.subject_key 有外键指向 subjects；新科目先插入占位行，题目写完后再更新完整汇总。
      if (!existingSubject) {
        await tx.upsertSubject({
          subjectKey: key, name, dirName: dir, sortOrder: order, status,
          questionCount: 0, singleCount: 0, multiCount: 0, judgeCount: 0, shortCount: 0, hotCount: 0,
          version: 0, updatedAtMs: nowMs,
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
      const summaryRow = {
        subjectKey: key, name, dirName: dir, sortOrder: order, status,
        questionCount: activeRows.length,
        singleCount: counts.single, multiCount: counts.multi,
        judgeCount: counts.judge, shortCount: counts.short,
        hotCount,
        version: (existingSubject ? existingSubject.version : 0) + (changed || !existingSubject ? 1 : 0),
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
        || existingSubject.hot_count !== summaryRow.hotCount;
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
        key, name, status, bankFound: rows !== null, total: activeRows.length,
        inserted, updated, skipped, archived, version: summaryRow.version,
        recordMoved, recordDeleted,
      });
      log(`[${key}] ${name}：active=${status === 'active' ? '是' : '否'} 题库 ${activeRows.length} 题，`
        + `新增 ${inserted} / 更新 ${updated} / 跳过 ${skipped} / 归档 ${archived}，`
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
