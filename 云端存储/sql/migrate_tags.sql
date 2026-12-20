-- 考纲标签扩展迁移脚本（幂等，可在已有数据库上重复执行）。
-- 与 sql/init.sql 保持一致：subjects 增加 tags_json，questions 增加 chapter_key / points_json 及章节索引。

SET @db_name = DATABASE();

-- 1) subjects.tags_json
SET @sql = (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE subjects ADD COLUMN tags_json MEDIUMTEXT NULL COMMENT ''考纲章节与知识点目录 JSON'' AFTER version',
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db_name AND TABLE_NAME = 'subjects' AND COLUMN_NAME = 'tags_json'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 2) questions.chapter_key
SET @sql = (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE questions ADD COLUMN chapter_key VARCHAR(32) NOT NULL DEFAULT '''' COMMENT ''考纲主章节 key'' AFTER content_hash',
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db_name AND TABLE_NAME = 'questions' AND COLUMN_NAME = 'chapter_key'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 3) questions.points_json
SET @sql = (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE questions ADD COLUMN points_json MEDIUMTEXT NULL COMMENT ''考纲知识点 key 数组 JSON'' AFTER chapter_key',
    'SELECT 1')
  FROM information_schema.COLUMNS
  WHERE TABLE_SCHEMA = @db_name AND TABLE_NAME = 'questions' AND COLUMN_NAME = 'points_json'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;

-- 4) questions(subject_key, status, chapter_key) 索引
SET @sql = (
  SELECT IF(COUNT(*) = 0,
    'ALTER TABLE questions ADD INDEX idx_questions_subject_chapter (subject_key, status, chapter_key)',
    'SELECT 1')
  FROM information_schema.STATISTICS
  WHERE TABLE_SCHEMA = @db_name AND TABLE_NAME = 'questions' AND INDEX_NAME = 'idx_questions_subject_chapter'
);
PREPARE stmt FROM @sql;
EXECUTE stmt;
DEALLOCATE PREPARE stmt;
