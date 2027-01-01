-- 刷题云同步 MySQL 建表脚本（可重复执行）。
-- 在已有云 MySQL 数据库里执行一次；字符集统一 utf8mb4，时间统一用毫秒时间戳 BIGINT。

CREATE TABLE IF NOT EXISTS users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  username VARCHAR(32) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('user', 'admin') NOT NULL DEFAULT 'user',
  quota_bytes BIGINT UNSIGNED NOT NULL DEFAULT 5242880,
  status ENUM('active', 'disabled') NOT NULL DEFAULT 'active',
  failed_login_count INT UNSIGNED NOT NULL DEFAULT 0,
  locked_until_ms BIGINT NOT NULL DEFAULT 0,
  created_at_ms BIGINT NOT NULL,
  updated_at_ms BIGINT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_users_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='云同步账号';

CREATE TABLE IF NOT EXISTS sessions (
  token_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  created_at_ms BIGINT NOT NULL,
  expires_at_ms BIGINT NOT NULL,
  PRIMARY KEY (token_hash),
  KEY idx_sessions_user (user_id),
  KEY idx_sessions_expires (expires_at_ms),
  CONSTRAINT fk_sessions_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='登录会话（只存 token 哈希）';

CREATE TABLE IF NOT EXISTS quiz_records (
  user_id BIGINT UNSIGNED NOT NULL,
  subject_key VARCHAR(100) NOT NULL,
  state_json MEDIUMTEXT NOT NULL,
  size_bytes INT UNSIGNED NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  updated_at_ms BIGINT NOT NULL,
  PRIMARY KEY (user_id, subject_key),
  CONSTRAINT fk_records_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='每用户每科目一条学习记录';

CREATE TABLE IF NOT EXISTS invite_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  code_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  code_hint VARCHAR(8) NOT NULL,
  max_uses INT UNSIGNED NOT NULL DEFAULT 1,
  used_count INT UNSIGNED NOT NULL DEFAULT 0,
  expires_at_ms BIGINT NOT NULL DEFAULT 0,
  revoked_at_ms BIGINT NOT NULL DEFAULT 0,
  created_by BIGINT UNSIGNED NULL,
  created_at_ms BIGINT NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uk_invites_hash (code_hash),
  CONSTRAINT fk_invites_creator FOREIGN KEY (created_by) REFERENCES users (id) ON DELETE SET NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='注册邀请码（只存哈希与尾号）';

CREATE TABLE IF NOT EXISTS subjects (
  subject_key VARCHAR(64) NOT NULL,
  name VARCHAR(100) NOT NULL,
  dir_name VARCHAR(100) NOT NULL,
  sort_order INT NOT NULL DEFAULT 0,
  status ENUM('active', 'planned', 'archived') NOT NULL DEFAULT 'planned',
  question_count INT UNSIGNED NOT NULL DEFAULT 0,
  single_count INT UNSIGNED NOT NULL DEFAULT 0,
  multi_count INT UNSIGNED NOT NULL DEFAULT 0,
  judge_count INT UNSIGNED NOT NULL DEFAULT 0,
  short_count INT UNSIGNED NOT NULL DEFAULT 0,
  hot_count INT UNSIGNED NOT NULL DEFAULT 0,
  version INT UNSIGNED NOT NULL DEFAULT 0,
  tags_json MEDIUMTEXT NULL COMMENT '考纲章节与知识点目录 JSON',
  updated_at_ms BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (subject_key),
  KEY idx_subjects_status_order (status, sort_order)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='统一题库科目注册表（导入脚本维护）';

CREATE TABLE IF NOT EXISTS questions (
  subject_key VARCHAR(64) NOT NULL,
  question_id INT UNSIGNED NOT NULL,
  uid VARCHAR(128) NOT NULL,
  seq INT UNSIGNED NOT NULL DEFAULT 0,
  type VARCHAR(16) NOT NULL,
  type_group VARCHAR(16) NOT NULL,
  stem MEDIUMTEXT NOT NULL,
  options_json MEDIUMTEXT NOT NULL,
  answer_letters VARCHAR(16) NOT NULL DEFAULT '',
  answer MEDIUMTEXT NOT NULL,
  answer_source VARCHAR(32) NOT NULL DEFAULT '',
  hot_count INT UNSIGNED NOT NULL DEFAULT 1,
  sources_json TEXT NOT NULL,
  explain_text MEDIUMTEXT NOT NULL,
  explain_source VARCHAR(32) NOT NULL DEFAULT '',
  content_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  chapter_key VARCHAR(32) NOT NULL DEFAULT '' COMMENT '考纲主章节 key',
  points_json MEDIUMTEXT NULL COMMENT '考纲知识点 key 数组 JSON',
  status ENUM('active', 'archived') NOT NULL DEFAULT 'active',
  updated_at_ms BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (subject_key, question_id),
  UNIQUE KEY uk_questions_uid (uid),
  KEY idx_questions_subject_group (subject_key, status, type_group, seq),
  KEY idx_questions_subject_chapter (subject_key, status, chapter_key),
  CONSTRAINT fk_questions_subject FOREIGN KEY (subject_key) REFERENCES subjects (subject_key) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='统一题库题目（导入时解析入库，运行时不再解析原始 HTML）';

CREATE TABLE IF NOT EXISTS user_secret_vaults (
  user_id BIGINT UNSIGNED NOT NULL,
  vault_json TEXT NOT NULL,
  size_bytes INT UNSIGNED NOT NULL DEFAULT 0,
  updated_at_ms BIGINT NOT NULL,
  PRIMARY KEY (user_id),
  CONSTRAINT fk_secret_vaults_user FOREIGN KEY (user_id) REFERENCES users (id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COMMENT='用户 API Key 零知识加密密文库（仅存浏览器端加密信封）';
