CREATE DATABASE IF NOT EXISTS jayson_blog CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;
USE jayson_blog;

CREATE TABLE IF NOT EXISTS authors (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  bio VARCHAR(255) NOT NULL DEFAULT '',
  avatar VARCHAR(500) NOT NULL DEFAULT '',
  email VARCHAR(190) NULL,
  github_url VARCHAR(500) NULL,
  qq_url VARCHAR(500) NULL,
  rss_url VARCHAR(500) NULL,
  links JSON NOT NULL DEFAULT (JSON_ARRAY()),
  profile JSON NOT NULL DEFAULT (JSON_OBJECT()),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS categories (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  slug VARCHAR(100) NOT NULL UNIQUE,
  description VARCHAR(255) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS tags (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  slug VARCHAR(100) NOT NULL UNIQUE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS posts (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  slug VARCHAR(180) NOT NULL UNIQUE,
  filename VARCHAR(255) NOT NULL DEFAULT '',
  title VARCHAR(255) NOT NULL,
  excerpt TEXT NOT NULL,
  content LONGTEXT NOT NULL,
  cover VARCHAR(500) NULL,
  top_image VARCHAR(500) NULL,
  access_password_hash VARCHAR(255) NULL,
  access_password_hint VARCHAR(40) NULL,
  limit_views_per_client BOOLEAN NOT NULL DEFAULT FALSE,
  max_views_per_client INT UNSIGNED NULL DEFAULT NULL,
  category_id BIGINT UNSIGNED NULL,
  status ENUM('draft', 'published') NOT NULL DEFAULT 'draft',
  pinned BOOLEAN NOT NULL DEFAULT FALSE,
  views INT UNSIGNED NOT NULL DEFAULT 0,
  words INT UNSIGNED NOT NULL DEFAULT 0,
  minutes SMALLINT UNSIGNED NOT NULL DEFAULT 1,
  published_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_posts_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE SET NULL,
  INDEX idx_posts_status_date (status, published_at),
  INDEX idx_posts_category (category_id)
) ENGINE=InnoDB;

-- A post may be shown in more than one category. Keep category_id as the
-- first-category compatibility column used by older queries and clients.
CREATE TABLE IF NOT EXISTS post_categories (
  post_id BIGINT UNSIGNED NOT NULL,
  category_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (post_id, category_id),
  CONSTRAINT fk_post_categories_post FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  CONSTRAINT fk_post_categories_category FOREIGN KEY (category_id) REFERENCES categories(id) ON DELETE CASCADE,
  INDEX idx_post_categories_category (category_id)
) ENGINE=InnoDB;

-- Idempotent upgrades for databases created before article editor metadata
-- was added. Existing filenames use the stable URL slug as their fallback.
SET @blog_post_filename_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'posts' AND COLUMN_NAME = 'filename') = 0,
  'ALTER TABLE posts ADD COLUMN filename VARCHAR(255) NOT NULL DEFAULT '''' AFTER slug',
  'SELECT 1'
);
PREPARE blog_post_filename_statement FROM @blog_post_filename_sql;
EXECUTE blog_post_filename_statement;
DEALLOCATE PREPARE blog_post_filename_statement;

SET @blog_post_top_image_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'posts' AND COLUMN_NAME = 'top_image') = 0,
  'ALTER TABLE posts ADD COLUMN top_image VARCHAR(500) NULL AFTER cover',
  'SELECT 1'
);
PREPARE blog_post_top_image_statement FROM @blog_post_top_image_sql;
EXECUTE blog_post_top_image_statement;
DEALLOCATE PREPARE blog_post_top_image_statement;

-- Backfill only when there is work to do. This keeps repeated startup migrations
-- read-only once legacy rows have been normalized.
SET @blog_post_filename_backfill_sql = IF(
  EXISTS (SELECT 1 FROM posts WHERE filename = '' OR filename IS NULL),
  'UPDATE posts SET filename = slug WHERE filename = '''' OR filename IS NULL',
  'SELECT 1'
);
PREPARE blog_post_filename_backfill_statement FROM @blog_post_filename_backfill_sql;
EXECUTE blog_post_filename_backfill_statement;
DEALLOCATE PREPARE blog_post_filename_backfill_statement;

SET @blog_post_categories_backfill_sql = IF(
  EXISTS (
    SELECT 1
    FROM posts p
    LEFT JOIN post_categories pc ON pc.post_id = p.id AND pc.category_id = p.category_id
    WHERE p.category_id IS NOT NULL AND pc.post_id IS NULL
  ),
  'INSERT IGNORE INTO post_categories (post_id, category_id) SELECT p.id, p.category_id FROM posts p WHERE p.category_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM post_categories pc WHERE pc.post_id = p.id AND pc.category_id = p.category_id)',
  'SELECT 1'
);
PREPARE blog_post_categories_backfill_statement FROM @blog_post_categories_backfill_sql;
EXECUTE blog_post_categories_backfill_statement;
DEALLOCATE PREPARE blog_post_categories_backfill_statement;

CREATE TABLE IF NOT EXISTS post_tags (
  post_id BIGINT UNSIGNED NOT NULL,
  tag_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (post_id, tag_id),
  CONSTRAINT fk_post_tags_post FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  CONSTRAINT fk_post_tags_tag FOREIGN KEY (tag_id) REFERENCES tags(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS dynamics (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  body TEXT NOT NULL,
  images JSON NOT NULL DEFAULT (JSON_ARRAY()),
  published_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_dynamics_date (published_at)
) ENGINE=InnoDB;

-- Keep normal startup migrations idempotent for databases created before the
-- configurable profile and image-enabled dynamics were introduced.
SET @blog_author_links_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'authors' AND COLUMN_NAME = 'links') = 0,
  'ALTER TABLE authors ADD COLUMN links JSON NOT NULL DEFAULT (JSON_ARRAY()) AFTER rss_url',
  'SELECT 1'
);
PREPARE blog_author_links_statement FROM @blog_author_links_sql;
EXECUTE blog_author_links_statement;
DEALLOCATE PREPARE blog_author_links_statement;

-- Extra profile data is deliberately kept as one JSON document. It lets the
-- author homepage grow without fragmenting the single-author site model.
SET @blog_author_profile_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'authors' AND COLUMN_NAME = 'profile') = 0,
  'ALTER TABLE authors ADD COLUMN profile JSON NOT NULL DEFAULT (JSON_OBJECT()) AFTER links',
  'SELECT 1'
);
PREPARE blog_author_profile_statement FROM @blog_author_profile_sql;
EXECUTE blog_author_profile_statement;
DEALLOCATE PREPARE blog_author_profile_statement;

SET @blog_dynamic_images_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dynamics' AND COLUMN_NAME = 'images') = 0,
  'ALTER TABLE dynamics ADD COLUMN images JSON NOT NULL DEFAULT (JSON_ARRAY()) AFTER body',
  'SELECT 1'
);
PREPARE blog_dynamic_images_statement FROM @blog_dynamic_images_sql;
EXECUTE blog_dynamic_images_statement;
DEALLOCATE PREPARE blog_dynamic_images_statement;

SET @blog_dynamic_updated_at_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'dynamics' AND COLUMN_NAME = 'updated_at') = 0,
  'ALTER TABLE dynamics ADD COLUMN updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP AFTER created_at',
  'SELECT 1'
);
PREPARE blog_dynamic_updated_at_statement FROM @blog_dynamic_updated_at_sql;
EXECUTE blog_dynamic_updated_at_statement;
DEALLOCATE PREPARE blog_dynamic_updated_at_statement;

CREATE TABLE IF NOT EXISTS comments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  post_id BIGINT UNSIGNED NULL,
  author_name VARCHAR(120) NOT NULL,
  author_email VARCHAR(190) NULL,
  body TEXT NOT NULL,
  status ENUM('pending', 'approved', 'spam') NOT NULL DEFAULT 'pending',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_comments_post FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  INDEX idx_comments_post_status (post_id, status, created_at)
) ENGINE=InnoDB;

-- User accounts and public comment data. These tables intentionally use the
-- existing comments table instead of replacing it, so installations upgraded
-- from the first schema keep their published comments.
CREATE TABLE IF NOT EXISTS comment_users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  account VARCHAR(64) NOT NULL UNIQUE,
  nickname VARCHAR(120) NOT NULL,
  email VARCHAR(190) NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  avatar_url VARCHAR(512) NOT NULL DEFAULT '',
  avatar_source ENUM('preset', 'upload', 'url') NOT NULL DEFAULT 'preset',
  signature VARCHAR(500) NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  is_admin BOOLEAN NOT NULL DEFAULT FALSE,
  storage_location ENUM('server', 'cloudflare') DEFAULT NULL,
  storage_location_switched_at DATETIME NULL,
  registration_ip VARCHAR(128) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  last_login_at DATETIME NULL,
  INDEX idx_comment_users_active (is_active),
  INDEX idx_comment_users_created (created_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS storage_migrations (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  from_location ENUM('server', 'cloudflare') NOT NULL,
  to_location ENUM('server', 'cloudflare') NOT NULL,
  status ENUM('pending', 'in_progress', 'completed', 'failed') NOT NULL DEFAULT 'pending',
  total_files INT UNSIGNED NOT NULL DEFAULT 0,
  migrated_files INT UNSIGNED NOT NULL DEFAULT 0,
  total_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  migrated_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  current_file VARCHAR(255) NULL,
  error_message TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  completed_at DATETIME NULL,
  INDEX idx_storage_migrations_user_status (user_id, status),
  CONSTRAINT fk_storage_migrations_user FOREIGN KEY (user_id) REFERENCES comment_users (id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS comment_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  user_id BIGINT UNSIGNED NOT NULL,
  expires_at DATETIME NOT NULL,
  last_used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_comment_sessions_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  INDEX idx_comment_sessions_expiry (expires_at),
  INDEX idx_comment_sessions_user (user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS comment_oidc_identities (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  issuer VARBINARY(512) NOT NULL,
  subject VARBINARY(255) NOT NULL,
  UNIQUE KEY uq_comment_oidc_identity (issuer, subject),
  CONSTRAINT fk_comment_oidc_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS comment_oidc_flows (
  browser_hash CHAR(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL PRIMARY KEY,
  state VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  nonce VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  pkce_verifier VARCHAR(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  return_to VARCHAR(2048) NOT NULL,
  callback_used BOOLEAN NOT NULL DEFAULT FALSE,
  verified_identity JSON NULL,
  expires_at DATETIME NOT NULL,
  INDEX idx_comment_oidc_flow_expiry (expires_at)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS comment_email_codes (
  email VARCHAR(190) NOT NULL,
  scope VARCHAR(16) NOT NULL DEFAULT 'register',
  code_hash CHAR(64) NOT NULL,
  attempts TINYINT UNSIGNED NOT NULL DEFAULT 0,
  sent_at DATETIME NOT NULL,
  expires_at DATETIME NOT NULL,
  PRIMARY KEY (email, scope),
  INDEX idx_comment_email_codes_expiry (expires_at)
) ENGINE=InnoDB;

-- Older installs keyed only on email. Register and reset codes for the same
-- address must be stored as separate rows.
SET @blog_email_code_scope_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comment_email_codes' AND COLUMN_NAME = 'scope') = 0,
  'ALTER TABLE comment_email_codes ADD COLUMN scope VARCHAR(16) NOT NULL DEFAULT ''register'' AFTER email',
  'SELECT 1'
);
PREPARE blog_email_code_scope_statement FROM @blog_email_code_scope_sql;
EXECUTE blog_email_code_scope_statement;
DEALLOCATE PREPARE blog_email_code_scope_statement;

SET @blog_email_code_pk_sql = IF(
  (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'comment_email_codes' AND CONSTRAINT_NAME = 'PRIMARY' AND COLUMN_NAME = 'scope') = 0,
  'ALTER TABLE comment_email_codes DROP PRIMARY KEY, ADD PRIMARY KEY (email, scope)',
  'SELECT 1'
);
PREPARE blog_email_code_pk_statement FROM @blog_email_code_pk_sql;
EXECUTE blog_email_code_pk_statement;
DEALLOCATE PREPARE blog_email_code_pk_statement;

CREATE TABLE IF NOT EXISTS comment_stickers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  image_url VARCHAR(1000) NOT NULL,
  mime_type VARCHAR(128) NOT NULL DEFAULT 'image/png',
  byte_size INT UNSIGNED NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_comment_stickers_active (is_active, sort_order, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS comment_user_stickers (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  image_url VARCHAR(1000) NOT NULL,
  mime_type VARCHAR(128) NOT NULL DEFAULT 'image/png',
  byte_size INT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_comment_user_stickers_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  INDEX idx_comment_user_stickers_user (user_id, created_at)
) ENGINE=InnoDB;

-- Unified per-user storage. Images uploaded for the image host, avatars,
-- comment images and personal stickers are tracked here when they belong to
-- an authenticated user. Clipboard bodies are kept in a separate table so
-- they can be edited without rewriting image metadata; both tables share the
-- same 30MB quota in the API.
CREATE TABLE IF NOT EXISTS user_storage_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(32) NOT NULL DEFAULT 'image',
  name VARCHAR(255) NOT NULL DEFAULT '',
  storage_url VARCHAR(1000) NOT NULL,
  storage_key VARCHAR(255) NOT NULL DEFAULT '',
  mime_type VARCHAR(128) NOT NULL DEFAULT 'application/octet-stream',
  byte_size INT UNSIGNED NOT NULL DEFAULT 0,
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  public_token CHAR(43) NULL UNIQUE,
  access_password_hash VARCHAR(255) NULL,
  access_password_hint VARCHAR(40) NULL,
  view_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  limit_views BOOLEAN NOT NULL DEFAULT FALSE,
  max_views INT UNSIGNED NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_user_storage_items_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  INDEX idx_user_storage_items_user (user_id, created_at),
  INDEX idx_user_storage_items_kind (user_id, kind),
  INDEX idx_user_storage_items_public (is_public, public_token)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS user_clipboards (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  title VARCHAR(255) NOT NULL DEFAULT '',
  content LONGTEXT NOT NULL,
  content_type VARCHAR(16) NOT NULL DEFAULT 'text',
  language VARCHAR(32) NOT NULL DEFAULT '',
  byte_size INT UNSIGNED NOT NULL DEFAULT 0,
  is_public BOOLEAN NOT NULL DEFAULT FALSE,
  public_token CHAR(43) NULL UNIQUE,
  access_password_hash VARCHAR(255) NULL,
  access_password_hint VARCHAR(40) NULL,
  view_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  limit_views BOOLEAN NOT NULL DEFAULT FALSE,
  max_views INT UNSIGNED NULL DEFAULT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_user_clipboards_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  INDEX idx_user_clipboards_user (user_id, updated_at),
  INDEX idx_user_clipboards_public (is_public, public_token)
) ENGINE=InnoDB;

SET @blog_clipboard_type_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_clipboards' AND COLUMN_NAME = 'content_type') = 0,
  'ALTER TABLE user_clipboards ADD COLUMN content_type VARCHAR(16) NOT NULL DEFAULT ''text'' AFTER content',
  'SELECT 1'
);
PREPARE blog_clipboard_type_statement FROM @blog_clipboard_type_sql;
EXECUTE blog_clipboard_type_statement;
DEALLOCATE PREPARE blog_clipboard_type_statement;

SET @blog_clipboard_language_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_clipboards' AND COLUMN_NAME = 'language') = 0,
  'ALTER TABLE user_clipboards ADD COLUMN language VARCHAR(32) NOT NULL DEFAULT '''' AFTER content_type',
  'SELECT 1'
);
PREPARE blog_clipboard_language_statement FROM @blog_clipboard_language_sql;
EXECUTE blog_clipboard_language_statement;
DEALLOCATE PREPARE blog_clipboard_language_statement;

SET @blog_storage_access_password_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_storage_items' AND COLUMN_NAME = 'access_password_hash') = 0,
  'ALTER TABLE user_storage_items ADD COLUMN access_password_hash VARCHAR(255) NULL AFTER public_token',
  'SELECT 1'
);
PREPARE blog_storage_access_password_statement FROM @blog_storage_access_password_sql;
EXECUTE blog_storage_access_password_statement;
DEALLOCATE PREPARE blog_storage_access_password_statement;

SET @blog_clipboard_access_password_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_clipboards' AND COLUMN_NAME = 'access_password_hash') = 0,
  'ALTER TABLE user_clipboards ADD COLUMN access_password_hash VARCHAR(255) NULL AFTER public_token',
  'SELECT 1'
);
PREPARE blog_clipboard_access_password_statement FROM @blog_clipboard_access_password_sql;
EXECUTE blog_clipboard_access_password_statement;
DEALLOCATE PREPARE blog_clipboard_access_password_statement;

SET @blog_storage_access_hint_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_storage_items' AND COLUMN_NAME = 'access_password_hint') = 0,
  'ALTER TABLE user_storage_items ADD COLUMN access_password_hint VARCHAR(40) NULL AFTER access_password_hash',
  'SELECT 1'
);
PREPARE blog_storage_access_hint_statement FROM @blog_storage_access_hint_sql;
EXECUTE blog_storage_access_hint_statement;
DEALLOCATE PREPARE blog_storage_access_hint_statement;

SET @blog_clipboard_access_hint_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_clipboards' AND COLUMN_NAME = 'access_password_hint') = 0,
  'ALTER TABLE user_clipboards ADD COLUMN access_password_hint VARCHAR(40) NULL AFTER access_password_hash',
  'SELECT 1'
);
PREPARE blog_clipboard_access_hint_statement FROM @blog_clipboard_access_hint_sql;
EXECUTE blog_clipboard_access_hint_statement;
DEALLOCATE PREPARE blog_clipboard_access_hint_statement;

SET @blog_storage_limit_views_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_storage_items' AND COLUMN_NAME = 'limit_views') = 0,
  'ALTER TABLE user_storage_items ADD COLUMN limit_views BOOLEAN NOT NULL DEFAULT FALSE AFTER view_count, ADD COLUMN max_views INT UNSIGNED NULL AFTER limit_views',
  'SELECT 1'
);
PREPARE blog_storage_limit_views_statement FROM @blog_storage_limit_views_sql;
EXECUTE blog_storage_limit_views_statement;
DEALLOCATE PREPARE blog_storage_limit_views_statement;

-- 上一次 ALTER 同时加了两列，但只按 limit_views 判断；max_views 单独补一次，避免半途失败后再也补不上
SET @blog_storage_max_views_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_storage_items' AND COLUMN_NAME = 'max_views') = 0,
  'ALTER TABLE user_storage_items ADD COLUMN max_views INT UNSIGNED NULL AFTER limit_views',
  'SELECT 1'
);
PREPARE blog_storage_max_views_statement FROM @blog_storage_max_views_sql;
EXECUTE blog_storage_max_views_statement;
DEALLOCATE PREPARE blog_storage_max_views_statement;

SET @blog_clipboard_limit_views_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_clipboards' AND COLUMN_NAME = 'limit_views') = 0,
  'ALTER TABLE user_clipboards ADD COLUMN limit_views BOOLEAN NOT NULL DEFAULT FALSE AFTER view_count, ADD COLUMN max_views INT UNSIGNED NULL AFTER limit_views',
  'SELECT 1'
);
PREPARE blog_clipboard_limit_views_statement FROM @blog_clipboard_limit_views_sql;
EXECUTE blog_clipboard_limit_views_statement;
DEALLOCATE PREPARE blog_clipboard_limit_views_statement;

-- 同上：max_views 可能因为上一次 ALTER 失败而缺失，单独判断一次
SET @blog_clipboard_max_views_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'user_clipboards' AND COLUMN_NAME = 'max_views') = 0,
  'ALTER TABLE user_clipboards ADD COLUMN max_views INT UNSIGNED NULL AFTER limit_views',
  'SELECT 1'
);
PREPARE blog_clipboard_max_views_statement FROM @blog_clipboard_max_views_sql;
EXECUTE blog_clipboard_max_views_statement;
DEALLOCATE PREPARE blog_clipboard_max_views_statement;

-- The original comments table predates user sessions and threaded replies.
-- Add the new columns only when they are missing so this file remains safe to
-- run repeatedly against an existing database.
SET @blog_comment_user_id_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'user_id') = 0, 'ALTER TABLE comments ADD COLUMN user_id BIGINT UNSIGNED NULL AFTER post_id', 'SELECT 1');
PREPARE blog_comment_user_id_statement FROM @blog_comment_user_id_sql; EXECUTE blog_comment_user_id_statement; DEALLOCATE PREPARE blog_comment_user_id_statement;
SET @blog_comment_parent_id_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'parent_id') = 0, 'ALTER TABLE comments ADD COLUMN parent_id BIGINT UNSIGNED NULL AFTER user_id', 'SELECT 1');
PREPARE blog_comment_parent_id_statement FROM @blog_comment_parent_id_sql; EXECUTE blog_comment_parent_id_statement; DEALLOCATE PREPARE blog_comment_parent_id_statement;
SET @blog_comment_avatar_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'author_avatar') = 0, 'ALTER TABLE comments ADD COLUMN author_avatar VARCHAR(512) NOT NULL DEFAULT '''' AFTER author_name', 'SELECT 1');
PREPARE blog_comment_avatar_statement FROM @blog_comment_avatar_sql; EXECUTE blog_comment_avatar_statement; DEALLOCATE PREPARE blog_comment_avatar_statement;
SET @blog_comment_ip_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'client_ip') = 0, 'ALTER TABLE comments ADD COLUMN client_ip VARCHAR(128) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE blog_comment_ip_statement FROM @blog_comment_ip_sql; EXECUTE blog_comment_ip_statement; DEALLOCATE PREPARE blog_comment_ip_statement;
SET @blog_comment_ip_location_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'ip_location') = 0, 'ALTER TABLE comments ADD COLUMN ip_location VARCHAR(255) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE blog_comment_ip_location_statement FROM @blog_comment_ip_location_sql; EXECUTE blog_comment_ip_location_statement; DEALLOCATE PREPARE blog_comment_ip_location_statement;
SET @blog_comment_client_browser_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'client_browser') = 0, 'ALTER TABLE comments ADD COLUMN client_browser VARCHAR(128) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE blog_comment_client_browser_statement FROM @blog_comment_client_browser_sql; EXECUTE blog_comment_client_browser_statement; DEALLOCATE PREPARE blog_comment_client_browser_statement;
SET @blog_comment_client_os_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'client_os') = 0, 'ALTER TABLE comments ADD COLUMN client_os VARCHAR(128) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE blog_comment_client_os_statement FROM @blog_comment_client_os_sql; EXECUTE blog_comment_client_os_statement; DEALLOCATE PREPARE blog_comment_client_os_statement;
SET @blog_comment_client_device_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'client_device') = 0, 'ALTER TABLE comments ADD COLUMN client_device VARCHAR(64) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE blog_comment_client_device_statement FROM @blog_comment_client_device_sql; EXECUTE blog_comment_client_device_statement; DEALLOCATE PREPARE blog_comment_client_device_statement;
SET @blog_comment_client_ua_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'client_ua') = 0, 'ALTER TABLE comments ADD COLUMN client_ua VARCHAR(512) NOT NULL DEFAULT ''''', 'SELECT 1');
PREPARE blog_comment_client_ua_statement FROM @blog_comment_client_ua_sql; EXECUTE blog_comment_client_ua_statement; DEALLOCATE PREPARE blog_comment_client_ua_statement;
SET @blog_comment_images_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'images') = 0, 'ALTER TABLE comments ADD COLUMN images JSON NOT NULL DEFAULT (JSON_ARRAY())', 'SELECT 1');
PREPARE blog_comment_images_statement FROM @blog_comment_images_sql; EXECUTE blog_comment_images_statement; DEALLOCATE PREPARE blog_comment_images_statement;
SET @blog_comment_admin_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'is_admin') = 0, 'ALTER TABLE comments ADD COLUMN is_admin BOOLEAN NOT NULL DEFAULT FALSE', 'SELECT 1');
PREPARE blog_comment_admin_statement FROM @blog_comment_admin_sql; EXECUTE blog_comment_admin_statement; DEALLOCATE PREPARE blog_comment_admin_statement;
SET @blog_comment_sticker_id_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'sticker_id') = 0, 'ALTER TABLE comments ADD COLUMN sticker_id BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE blog_comment_sticker_id_statement FROM @blog_comment_sticker_id_sql; EXECUTE blog_comment_sticker_id_statement; DEALLOCATE PREPARE blog_comment_sticker_id_statement;
SET @blog_comment_personal_sticker_id_sql = IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'personal_sticker_id') = 0, 'ALTER TABLE comments ADD COLUMN personal_sticker_id BIGINT UNSIGNED NULL', 'SELECT 1');
PREPARE blog_comment_personal_sticker_id_statement FROM @blog_comment_personal_sticker_id_sql; EXECUTE blog_comment_personal_sticker_id_statement; DEALLOCATE PREPARE blog_comment_personal_sticker_id_statement;

-- Add nullable comment relationships only when their semantic foreign key is missing.
-- Legacy orphan IDs are cleared only in that case. A mismatched existing constraint
-- is left for explicit operator repair instead of being dropped automatically.
SET @blog_comments_user_fk_present = (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME WHERE k.CONSTRAINT_SCHEMA = DATABASE() AND k.TABLE_NAME = 'comments' AND k.COLUMN_NAME = 'user_id' AND k.REFERENCED_TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME = 'comment_users' AND k.REFERENCED_COLUMN_NAME = 'id' AND r.DELETE_RULE = 'SET NULL' AND (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE member WHERE member.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND member.TABLE_NAME = k.TABLE_NAME AND member.CONSTRAINT_NAME = k.CONSTRAINT_NAME) = 1);
SET @blog_comments_user_fk_count = (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'user_id' AND REFERENCED_TABLE_NAME IS NOT NULL);
SET @blog_comments_user_fixed_name_count = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_comments_user');
-- The deliberately unknown identifiers abort PREPARE on a conflict without
-- requiring CREATE ROUTINE privileges or leaving a persistent helper object.
SET @blog_comments_user_fk_validation_sql = CASE WHEN @blog_comments_user_fk_present > 1 THEN 'SELECT `ff_abort_comments_user_multiple_fks`' WHEN @blog_comments_user_fk_count > @blog_comments_user_fk_present THEN 'SELECT `ff_abort_comments_user_conflicting_fk`' WHEN @blog_comments_user_fk_present = 0 AND @blog_comments_user_fixed_name_count > 0 THEN 'SELECT `ff_abort_comments_user_fk_name_occupied`' ELSE 'SELECT 1' END;
PREPARE blog_comments_user_fk_validation_statement FROM @blog_comments_user_fk_validation_sql; EXECUTE blog_comments_user_fk_validation_statement; DEALLOCATE PREPARE blog_comments_user_fk_validation_statement;
SET @blog_comments_user_fk_cleanup_sql = IF(@blog_comments_user_fk_present = 0, 'UPDATE comments c LEFT JOIN comment_users p ON p.id = c.user_id SET c.user_id = NULL WHERE c.user_id IS NOT NULL AND p.id IS NULL', 'SELECT 1');
PREPARE blog_comments_user_fk_cleanup_statement FROM @blog_comments_user_fk_cleanup_sql; EXECUTE blog_comments_user_fk_cleanup_statement; DEALLOCATE PREPARE blog_comments_user_fk_cleanup_statement;
SET @blog_comments_user_fk_add_sql = IF(@blog_comments_user_fk_present = 0, 'ALTER TABLE comments ADD CONSTRAINT fk_comments_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE SET NULL', 'SELECT 1');
PREPARE blog_comments_user_fk_add_statement FROM @blog_comments_user_fk_add_sql; EXECUTE blog_comments_user_fk_add_statement; DEALLOCATE PREPARE blog_comments_user_fk_add_statement;
SET @blog_comments_parent_fk_present = (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME WHERE k.CONSTRAINT_SCHEMA = DATABASE() AND k.TABLE_NAME = 'comments' AND k.COLUMN_NAME = 'parent_id' AND k.REFERENCED_TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME = 'comments' AND k.REFERENCED_COLUMN_NAME = 'id' AND r.DELETE_RULE = 'SET NULL' AND (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE member WHERE member.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND member.TABLE_NAME = k.TABLE_NAME AND member.CONSTRAINT_NAME = k.CONSTRAINT_NAME) = 1);
SET @blog_comments_parent_fk_count = (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'parent_id' AND REFERENCED_TABLE_NAME IS NOT NULL);
SET @blog_comments_parent_fixed_name_count = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_comments_parent');
SET @blog_comments_parent_fk_validation_sql = CASE WHEN @blog_comments_parent_fk_present > 1 THEN 'SELECT `ff_abort_comments_parent_multiple_fks`' WHEN @blog_comments_parent_fk_count > @blog_comments_parent_fk_present THEN 'SELECT `ff_abort_comments_parent_conflicting_fk`' WHEN @blog_comments_parent_fk_present = 0 AND @blog_comments_parent_fixed_name_count > 0 THEN 'SELECT `ff_abort_comments_parent_fk_name_occupied`' ELSE 'SELECT 1' END;
PREPARE blog_comments_parent_fk_validation_statement FROM @blog_comments_parent_fk_validation_sql; EXECUTE blog_comments_parent_fk_validation_statement; DEALLOCATE PREPARE blog_comments_parent_fk_validation_statement;
SET @blog_comments_parent_fk_cleanup_sql = IF(@blog_comments_parent_fk_present = 0, 'UPDATE comments c LEFT JOIN comments p ON p.id = c.parent_id SET c.parent_id = NULL WHERE c.parent_id IS NOT NULL AND p.id IS NULL', 'SELECT 1');
PREPARE blog_comments_parent_fk_cleanup_statement FROM @blog_comments_parent_fk_cleanup_sql; EXECUTE blog_comments_parent_fk_cleanup_statement; DEALLOCATE PREPARE blog_comments_parent_fk_cleanup_statement;
SET @blog_comments_parent_fk_add_sql = IF(@blog_comments_parent_fk_present = 0, 'ALTER TABLE comments ADD CONSTRAINT fk_comments_parent FOREIGN KEY (parent_id) REFERENCES comments(id) ON DELETE SET NULL', 'SELECT 1');
PREPARE blog_comments_parent_fk_add_statement FROM @blog_comments_parent_fk_add_sql; EXECUTE blog_comments_parent_fk_add_statement; DEALLOCATE PREPARE blog_comments_parent_fk_add_statement;
SET @blog_comments_sticker_fk_present = (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME WHERE k.CONSTRAINT_SCHEMA = DATABASE() AND k.TABLE_NAME = 'comments' AND k.COLUMN_NAME = 'sticker_id' AND k.REFERENCED_TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME = 'comment_stickers' AND k.REFERENCED_COLUMN_NAME = 'id' AND r.DELETE_RULE = 'SET NULL' AND (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE member WHERE member.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND member.TABLE_NAME = k.TABLE_NAME AND member.CONSTRAINT_NAME = k.CONSTRAINT_NAME) = 1);
SET @blog_comments_sticker_fk_count = (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'sticker_id' AND REFERENCED_TABLE_NAME IS NOT NULL);
SET @blog_comments_sticker_fixed_name_count = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_comments_sticker');
SET @blog_comments_sticker_fk_validation_sql = CASE WHEN @blog_comments_sticker_fk_present > 1 THEN 'SELECT `ff_abort_comments_sticker_multiple_fks`' WHEN @blog_comments_sticker_fk_count > @blog_comments_sticker_fk_present THEN 'SELECT `ff_abort_comments_sticker_conflicting_fk`' WHEN @blog_comments_sticker_fk_present = 0 AND @blog_comments_sticker_fixed_name_count > 0 THEN 'SELECT `ff_abort_comments_sticker_fk_name_occupied`' ELSE 'SELECT 1' END;
PREPARE blog_comments_sticker_fk_validation_statement FROM @blog_comments_sticker_fk_validation_sql; EXECUTE blog_comments_sticker_fk_validation_statement; DEALLOCATE PREPARE blog_comments_sticker_fk_validation_statement;
SET @blog_comments_sticker_fk_cleanup_sql = IF(@blog_comments_sticker_fk_present = 0, 'UPDATE comments c LEFT JOIN comment_stickers p ON p.id = c.sticker_id SET c.sticker_id = NULL WHERE c.sticker_id IS NOT NULL AND p.id IS NULL', 'SELECT 1');
PREPARE blog_comments_sticker_fk_cleanup_statement FROM @blog_comments_sticker_fk_cleanup_sql; EXECUTE blog_comments_sticker_fk_cleanup_statement; DEALLOCATE PREPARE blog_comments_sticker_fk_cleanup_statement;
SET @blog_comments_sticker_fk_add_sql = IF(@blog_comments_sticker_fk_present = 0, 'ALTER TABLE comments ADD CONSTRAINT fk_comments_sticker FOREIGN KEY (sticker_id) REFERENCES comment_stickers(id) ON DELETE SET NULL', 'SELECT 1');
PREPARE blog_comments_sticker_fk_add_statement FROM @blog_comments_sticker_fk_add_sql; EXECUTE blog_comments_sticker_fk_add_statement; DEALLOCATE PREPARE blog_comments_sticker_fk_add_statement;
SET @blog_comments_personal_sticker_fk_present = (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE k JOIN information_schema.REFERENTIAL_CONSTRAINTS r ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME WHERE k.CONSTRAINT_SCHEMA = DATABASE() AND k.TABLE_NAME = 'comments' AND k.COLUMN_NAME = 'personal_sticker_id' AND k.REFERENCED_TABLE_SCHEMA = DATABASE() AND k.REFERENCED_TABLE_NAME = 'comment_user_stickers' AND k.REFERENCED_COLUMN_NAME = 'id' AND r.DELETE_RULE = 'SET NULL' AND (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE member WHERE member.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND member.TABLE_NAME = k.TABLE_NAME AND member.CONSTRAINT_NAME = k.CONSTRAINT_NAME) = 1);
SET @blog_comments_personal_sticker_fk_count = (SELECT COUNT(*) FROM information_schema.KEY_COLUMN_USAGE WHERE CONSTRAINT_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND COLUMN_NAME = 'personal_sticker_id' AND REFERENCED_TABLE_NAME IS NOT NULL);
SET @blog_comments_personal_sticker_fixed_name_count = (SELECT COUNT(*) FROM information_schema.TABLE_CONSTRAINTS WHERE CONSTRAINT_SCHEMA = DATABASE() AND CONSTRAINT_NAME = 'fk_comments_personal_sticker');
SET @blog_comments_personal_sticker_fk_validation_sql = CASE WHEN @blog_comments_personal_sticker_fk_present > 1 THEN 'SELECT `ff_abort_comments_personal_sticker_multiple_fks`' WHEN @blog_comments_personal_sticker_fk_count > @blog_comments_personal_sticker_fk_present THEN 'SELECT `ff_abort_comments_personal_sticker_conflicting_fk`' WHEN @blog_comments_personal_sticker_fk_present = 0 AND @blog_comments_personal_sticker_fixed_name_count > 0 THEN 'SELECT `ff_abort_comments_personal_sticker_fk_name_occupied`' ELSE 'SELECT 1' END;
PREPARE blog_comments_personal_sticker_fk_validation_statement FROM @blog_comments_personal_sticker_fk_validation_sql; EXECUTE blog_comments_personal_sticker_fk_validation_statement; DEALLOCATE PREPARE blog_comments_personal_sticker_fk_validation_statement;
SET @blog_comments_personal_sticker_fk_cleanup_sql = IF(@blog_comments_personal_sticker_fk_present = 0, 'UPDATE comments c LEFT JOIN comment_user_stickers p ON p.id = c.personal_sticker_id SET c.personal_sticker_id = NULL WHERE c.personal_sticker_id IS NOT NULL AND p.id IS NULL', 'SELECT 1');
PREPARE blog_comments_personal_sticker_fk_cleanup_statement FROM @blog_comments_personal_sticker_fk_cleanup_sql; EXECUTE blog_comments_personal_sticker_fk_cleanup_statement; DEALLOCATE PREPARE blog_comments_personal_sticker_fk_cleanup_statement;
SET @blog_comments_personal_sticker_fk_add_sql = IF(@blog_comments_personal_sticker_fk_present = 0, 'ALTER TABLE comments ADD CONSTRAINT fk_comments_personal_sticker FOREIGN KEY (personal_sticker_id) REFERENCES comment_user_stickers(id) ON DELETE SET NULL', 'SELECT 1');
PREPARE blog_comments_personal_sticker_fk_add_statement FROM @blog_comments_personal_sticker_fk_add_sql; EXECUTE blog_comments_personal_sticker_fk_add_statement; DEALLOCATE PREPARE blog_comments_personal_sticker_fk_add_statement;
SET @blog_comment_parent_index_sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND INDEX_NAME = 'idx_comments_parent') = 0, 'ALTER TABLE comments ADD INDEX idx_comments_parent (parent_id)', 'SELECT 1');
PREPARE blog_comment_parent_index_statement FROM @blog_comment_parent_index_sql; EXECUTE blog_comment_parent_index_statement; DEALLOCATE PREPARE blog_comment_parent_index_statement;
SET @blog_comment_user_index_sql = IF((SELECT COUNT(*) FROM information_schema.STATISTICS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'comments' AND INDEX_NAME = 'idx_comments_user') = 0, 'ALTER TABLE comments ADD INDEX idx_comments_user (user_id)', 'SELECT 1');
PREPARE blog_comment_user_index_statement FROM @blog_comment_user_index_sql; EXECUTE blog_comment_user_index_statement; DEALLOCATE PREPARE blog_comment_user_index_statement;

CREATE TABLE IF NOT EXISTS site_settings (
  setting_key VARCHAR(100) NOT NULL PRIMARY KEY,
  setting_value JSON NOT NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- Markdown-backed standalone pages. The transfer page keeps its friend links
-- as JSON so the page body and its presentation metadata can be edited as one
-- atomic record from the admin workspace.
CREATE TABLE IF NOT EXISTS managed_pages (
  page_key VARCHAR(32) NOT NULL PRIMARY KEY,
  title VARCHAR(255) NOT NULL DEFAULT '',
  content LONGTEXT NOT NULL,
  friend_links_intro VARCHAR(500) NOT NULL DEFAULT '',
  friend_links JSON NOT NULL DEFAULT (JSON_ARRAY()),
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- Release notes are stored as Markdown source. Rendering remains a frontend
-- concern, matching normal article and dynamic content handling.
CREATE TABLE IF NOT EXISTS changelogs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  slug VARCHAR(180) NOT NULL UNIQUE,
  title VARCHAR(255) NOT NULL,
  version VARCHAR(80) NOT NULL DEFAULT '',
  release_date DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  published BOOLEAN NOT NULL DEFAULT FALSE,
  content LONGTEXT NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_changelogs_published_date (published, release_date, id),
  INDEX idx_changelogs_date (release_date, id)
) ENGINE=InnoDB;

-- Basic public feedback records. Attachments can be added independently later;
-- the initial contract intentionally keeps this table text-only.
CREATE TABLE IF NOT EXISTS feedback_entries (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  category VARCHAR(32) NOT NULL DEFAULT 'other',
  subject VARCHAR(160) NOT NULL,
  content LONGTEXT NOT NULL,
  contact VARCHAR(254) NOT NULL DEFAULT '',
  page_url VARCHAR(1024) NOT NULL DEFAULT '',
  status VARCHAR(24) NOT NULL DEFAULT 'open',
  client_ip VARCHAR(128) NOT NULL DEFAULT '',
  client_ua VARCHAR(512) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_feedback_status_created (status, created_at, id),
  INDEX idx_feedback_created (created_at, id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS admin_users (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  username VARCHAR(60) NOT NULL UNIQUE,
  display_name VARCHAR(120) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('admin', 'superadmin') NOT NULL DEFAULT 'admin',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_login_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB;

-- Administrator credentials are initialized explicitly with
-- `tsx src/cli.ts set-admin-password`; no public, reusable password hash is
-- embedded in the schema.

CREATE TABLE IF NOT EXISTS admin_sessions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  user_id BIGINT UNSIGNED NOT NULL,
  expires_at DATETIME NOT NULL,
  last_used_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_admin_sessions_user FOREIGN KEY (user_id) REFERENCES admin_users(id) ON DELETE CASCADE,
  INDEX idx_admin_sessions_expiry (expires_at),
  INDEX idx_admin_sessions_user (user_id)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS audit_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  ip VARCHAR(128) NOT NULL DEFAULT '',
  method VARCHAR(16) NOT NULL DEFAULT '',
  path VARCHAR(512) NOT NULL DEFAULT '',
  action_name VARCHAR(255) NOT NULL DEFAULT '',
  status_code SMALLINT UNSIGNED NOT NULL DEFAULT 0,
  actor_role VARCHAR(32) NOT NULL DEFAULT '',
  actor_id VARCHAR(128) NOT NULL DEFAULT '',
  actor_account VARCHAR(128) NOT NULL DEFAULT '',
  client_name VARCHAR(255) NOT NULL DEFAULT '',
  client_ua VARCHAR(512) NOT NULL DEFAULT '',
  request_payload LONGTEXT NOT NULL,
  duration_ms INT UNSIGNED NOT NULL DEFAULT 0,
  INDEX idx_audit_created (created_at, id),
  INDEX idx_audit_ip (ip),
  INDEX idx_audit_method (method),
  INDEX idx_audit_path (path(191)),
  INDEX idx_audit_actor (actor_role, actor_account)
) ENGINE=InnoDB;

CREATE TABLE IF NOT EXISTS announcement_history (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  content LONGTEXT NOT NULL,
  published_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  is_visible BOOLEAN NOT NULL DEFAULT FALSE,
  is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  sort_order INT NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  INDEX idx_announcement_history_published (published_at),
  INDEX idx_announcement_history_display (is_visible, is_pinned, sort_order, published_at)
) ENGINE=InnoDB;

-- Files shared by an administrator. Bytes stay in a private directory; the
-- public token is the only download credential. Each administrator lists and
-- deletes only the rows they uploaded.
CREATE TABLE IF NOT EXISTS admin_drive_files (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_admin_id BIGINT UNSIGNED NULL,
  owner_username VARCHAR(60) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  storage_name CHAR(64) NOT NULL,
  mime_type VARCHAR(127) NOT NULL DEFAULT 'application/octet-stream',
  byte_size BIGINT UNSIGNED NOT NULL,
  public_token CHAR(43) NOT NULL,
  access_password_hash VARCHAR(255) NULL,
  access_password_hint VARCHAR(40) NULL,
  download_count BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_admin_drive_token (public_token),
  UNIQUE KEY uniq_admin_drive_storage (storage_name),
  INDEX idx_admin_drive_owner_created (owner_admin_id, created_at, id),
  INDEX idx_admin_drive_username_created (owner_username, created_at, id),
  CONSTRAINT fk_admin_drive_owner FOREIGN KEY (owner_admin_id) REFERENCES admin_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

SET @blog_drive_access_password_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admin_drive_files' AND COLUMN_NAME = 'access_password_hash') = 0,
  'ALTER TABLE admin_drive_files ADD COLUMN access_password_hash VARCHAR(255) NULL AFTER public_token',
  'SELECT 1'
);
PREPARE blog_drive_access_password_statement FROM @blog_drive_access_password_sql;
EXECUTE blog_drive_access_password_statement;
DEALLOCATE PREPARE blog_drive_access_password_statement;

SET @blog_drive_access_hint_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'admin_drive_files' AND COLUMN_NAME = 'access_password_hint') = 0,
  'ALTER TABLE admin_drive_files ADD COLUMN access_password_hint VARCHAR(40) NULL AFTER access_password_hash',
  'SELECT 1'
);
PREPARE blog_drive_access_hint_statement FROM @blog_drive_access_hint_sql;
EXECUTE blog_drive_access_hint_statement;
DEALLOCATE PREPARE blog_drive_access_hint_statement;

SET @blog_post_access_password_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'posts' AND COLUMN_NAME = 'access_password_hash') = 0,
  'ALTER TABLE posts ADD COLUMN access_password_hash VARCHAR(255) NULL AFTER cover',
  'SELECT 1'
);
PREPARE blog_post_access_password_statement FROM @blog_post_access_password_sql;
EXECUTE blog_post_access_password_statement;
DEALLOCATE PREPARE blog_post_access_password_statement;

SET @blog_post_access_hint_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'posts' AND COLUMN_NAME = 'access_password_hint') = 0,
  'ALTER TABLE posts ADD COLUMN access_password_hint VARCHAR(40) NULL AFTER access_password_hash',
  'SELECT 1'
);
PREPARE blog_post_access_hint_statement FROM @blog_post_access_hint_sql;
EXECUTE blog_post_access_hint_statement;
DEALLOCATE PREPARE blog_post_access_hint_statement;

SET @blog_post_client_limit_views_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'posts' AND COLUMN_NAME = 'limit_views_per_client') = 0,
  'ALTER TABLE posts ADD COLUMN limit_views_per_client BOOLEAN NOT NULL DEFAULT FALSE AFTER access_password_hint',
  'SELECT 1'
);
PREPARE blog_post_client_limit_views_stmt FROM @blog_post_client_limit_views_sql;
EXECUTE blog_post_client_limit_views_stmt;
DEALLOCATE PREPARE blog_post_client_limit_views_stmt;

-- [672] 两列拆成各自独立的守卫：合并 ALTER 若只成功一半，后续重跑时
-- limit_views_per_client 的守卫会跳过整条语句，max_views_per_client 永远补不上。
SET @blog_post_client_max_views_sql = IF(
  (SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'posts' AND COLUMN_NAME = 'max_views_per_client') = 0,
  'ALTER TABLE posts ADD COLUMN max_views_per_client INT UNSIGNED NULL AFTER limit_views_per_client',
  'SELECT 1'
);
PREPARE blog_post_client_max_views_stmt FROM @blog_post_client_max_views_sql;
EXECUTE blog_post_client_max_views_stmt;
DEALLOCATE PREPARE blog_post_client_max_views_stmt;

-- An in-progress upload. The file is appended in chunks so the browser can
-- advance progress only after this server has stored those bytes.
CREATE TABLE IF NOT EXISTS admin_drive_uploads (
  id CHAR(32) NOT NULL PRIMARY KEY,
  owner_admin_id BIGINT UNSIGNED NULL,
  owner_username VARCHAR(60) NOT NULL,
  original_name VARCHAR(255) NOT NULL,
  storage_name CHAR(64) NOT NULL,
  mime_type VARCHAR(127) NOT NULL DEFAULT 'application/octet-stream',
  byte_size BIGINT UNSIGNED NOT NULL,
  received_bytes BIGINT UNSIGNED NOT NULL DEFAULT 0,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_admin_drive_upload_storage (storage_name),
  INDEX idx_admin_drive_upload_owner (owner_admin_id, updated_at),
  CONSTRAINT fk_admin_drive_upload_owner FOREIGN KEY (owner_admin_id) REFERENCES admin_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- WebDAV drive tree. One virtual root per owner (admin or registered user) is
-- implied by parent_id IS NULL; the root itself is never stored. File bytes
-- live in the same storage backends as user-space uploads and are addressed by
-- the flat, unique storage_key. Paths are case-sensitive (utf8mb4_bin), so
-- clients can keep the exact names they created.
CREATE TABLE IF NOT EXISTS drive_nodes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_type ENUM('admin','user') NOT NULL,
  owner_id BIGINT UNSIGNED NOT NULL,
  parent_id BIGINT UNSIGNED NULL,
  path VARCHAR(700) COLLATE utf8mb4_bin NOT NULL,
  name VARCHAR(255) COLLATE utf8mb4_bin NOT NULL,
  node_type ENUM('file','folder') NOT NULL DEFAULT 'file',
  storage_key VARCHAR(255) NOT NULL DEFAULT '',
  mime_type VARCHAR(255) NOT NULL DEFAULT 'application/octet-stream',
  byte_size BIGINT UNSIGNED NOT NULL DEFAULT 0,
  etag CHAR(32) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_drive_nodes_owner_path (owner_type, owner_id, path),
  KEY idx_drive_nodes_parent (owner_type, owner_id, parent_id),
  KEY idx_drive_nodes_storage (storage_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- WebDAV LOCK state. A lock covers its path and, when depth = 'infinity', the
-- whole subtree; the token is returned to the client as opaquelocktoken:<uuid>.
CREATE TABLE IF NOT EXISTS drive_locks (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_type ENUM('admin','user') NOT NULL,
  owner_id BIGINT UNSIGNED NOT NULL,
  path VARCHAR(700) COLLATE utf8mb4_bin NOT NULL,
  lock_token VARCHAR(80) NOT NULL,
  lock_owner VARCHAR(255) NOT NULL DEFAULT '',
  depth VARCHAR(16) NOT NULL DEFAULT 'infinity',
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_drive_locks_owner_path (owner_type, owner_id, path),
  KEY idx_drive_locks_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Guest players keep a stable display name and avatar across games. Logged-in
-- scores point at comment_users instead, so nickname and avatar stay current.
CREATE TABLE IF NOT EXISTS game_guests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  token_hash CHAR(64) NOT NULL,
  display_name VARCHAR(32) NOT NULL,
  avatar_url VARCHAR(512) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_game_guest_token (token_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- One best record per player per board. Minesweeper stores elapsed milliseconds
-- and sorts upward; the other games store points and sort downward.
CREATE TABLE IF NOT EXISTS game_records (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  game_key VARCHAR(40) NOT NULL,
  user_id BIGINT UNSIGNED NULL,
  guest_id BIGINT UNSIGNED NULL,
  score BIGINT NOT NULL,
  lower_is_better TINYINT(1) NOT NULL DEFAULT 0,
  duration_ms INT UNSIGNED NOT NULL DEFAULT 0,
  achieved_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_game_record_user (game_key, user_id),
  UNIQUE KEY uniq_game_record_guest (game_key, guest_id),
  INDEX idx_game_records_rank (game_key, score, duration_ms, achieved_at),
  CONSTRAINT fk_game_records_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  CONSTRAINT fk_game_records_guest FOREIGN KEY (guest_id) REFERENCES game_guests(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Persistent attempt tracking and strict 24-hour cooldown for protected resources
-- (blog posts, online clipboards, user image hosting, admin drive files) across
-- IP, subnet, browser fingerprint, device ID, and user-agent.
CREATE TABLE IF NOT EXISTS access_cooldown_logs (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  target_key VARCHAR(120) NOT NULL,
  identifier_type VARCHAR(32) NOT NULL,
  identifier_value VARCHAR(180) NOT NULL,
  failed_count INT UNSIGNED NOT NULL DEFAULT 1,
  locked_until DATETIME NULL,
  last_failed_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_target_identifier (target_key, identifier_type, identifier_value),
  INDEX idx_cooldown_lookup (target_key, identifier_value),
  INDEX idx_locked_until (locked_until)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- View limits per single IP or logged-in account for blog posts
CREATE TABLE IF NOT EXISTS post_client_views (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  post_id BIGINT UNSIGNED NOT NULL,
  client_type ENUM('user', 'ip') NOT NULL,
  client_identifier VARCHAR(128) NOT NULL,
  view_count INT UNSIGNED NOT NULL DEFAULT 1,
  last_viewed_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_post_client (post_id, client_type, client_identifier),
  INDEX idx_post_views (post_id),
  CONSTRAINT fk_post_client_views_post FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- Device-flow grants for local agents. The browser login creates a normal
-- admin session only long enough to approve; the agent receives a separate
-- scoped token and never sees the administrator password.
CREATE TABLE IF NOT EXISTS agent_device_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_code_hash CHAR(64) NOT NULL UNIQUE,
  user_code CHAR(8) NOT NULL,
  client_name VARCHAR(120) NOT NULL DEFAULT 'Cursor 智能体',
  requested_scopes VARCHAR(500) NOT NULL,
  status ENUM('pending', 'approved', 'denied', 'expired') NOT NULL DEFAULT 'pending',
  admin_user_id BIGINT UNSIGNED NULL,
  grant_id BIGINT UNSIGNED NULL,
  delivery_token VARCHAR(128) NULL,
  expires_at DATETIME NOT NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_agent_device_admin FOREIGN KEY (admin_user_id) REFERENCES admin_users(id) ON DELETE SET NULL,
  INDEX idx_agent_device_user_code (user_code, status, expires_at),
  INDEX idx_agent_device_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS agent_grants (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  token_hash CHAR(64) NOT NULL UNIQUE,
  admin_user_id BIGINT UNSIGNED NOT NULL,
  client_name VARCHAR(120) NOT NULL DEFAULT 'Cursor 智能体',
  scopes VARCHAR(500) NOT NULL,
  expires_at DATETIME NOT NULL,
  last_used_at DATETIME NULL,
  revoked_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_agent_grants_admin FOREIGN KEY (admin_user_id) REFERENCES admin_users(id) ON DELETE CASCADE,
  INDEX idx_agent_grants_admin (admin_user_id, revoked_at),
  INDEX idx_agent_grants_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS agent_documents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  admin_user_id BIGINT UNSIGNED NOT NULL,
  grant_id BIGINT UNSIGNED NOT NULL,
  external_key VARCHAR(255) NOT NULL,
  post_id BIGINT UNSIGNED NOT NULL,
  content_hash CHAR(64) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_agent_document_owner (admin_user_id, external_key),
  CONSTRAINT fk_agent_documents_admin FOREIGN KEY (admin_user_id) REFERENCES admin_users(id) ON DELETE CASCADE,
  CONSTRAINT fk_agent_documents_grant FOREIGN KEY (grant_id) REFERENCES agent_grants(id) ON DELETE CASCADE,
  CONSTRAINT fk_agent_documents_post FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE,
  INDEX idx_agent_documents_post (post_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS agent_audit (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  grant_id BIGINT UNSIGNED NULL,
  admin_user_id BIGINT UNSIGNED NULL,
  action_name VARCHAR(40) NOT NULL,
  target VARCHAR(255) NOT NULL DEFAULT '',
  detail VARCHAR(500) NOT NULL DEFAULT '',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_agent_audit_created (created_at, id),
  INDEX idx_agent_audit_grant (grant_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 列宽已经足够时跳过 MODIFY：重复 ALTER 每次启动都要拿表锁，且会让迁移脚本变慢
SET @agent_device_scopes_sql = IF(
  (SELECT CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_device_requests' AND COLUMN_NAME = 'requested_scopes') < 500,
  'ALTER TABLE agent_device_requests MODIFY requested_scopes VARCHAR(500) NOT NULL',
  'SELECT 1'
);
PREPARE agent_device_scopes_statement FROM @agent_device_scopes_sql;
EXECUTE agent_device_scopes_statement;
DEALLOCATE PREPARE agent_device_scopes_statement;

SET @agent_grant_scopes_sql = IF(
  (SELECT CHARACTER_MAXIMUM_LENGTH FROM information_schema.COLUMNS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'agent_grants' AND COLUMN_NAME = 'scopes') < 500,
  'ALTER TABLE agent_grants MODIFY scopes VARCHAR(500) NOT NULL',
  'SELECT 1'
);
PREPARE agent_grant_scopes_statement FROM @agent_grant_scopes_sql;
EXECUTE agent_grant_scopes_statement;
DEALLOCATE PREPARE agent_grant_scopes_statement;

-- =====================================================================
-- 个人知识库系统 (Knowledge Base V1) 核心数据表
-- =====================================================================

-- 1. 用户活跃度事件流水与日聚合表
CREATE TABLE IF NOT EXISTS user_activity_events (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  activity_type ENUM('clipboard_save', 'image_upload', 'compiler_run', 'approved_comment', 'kb_manual_save') NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  fingerprint CHAR(64) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_user_activity_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_activity_idempotency (user_id, activity_type, idempotency_key),
  INDEX idx_user_activity_lookup (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS user_activity_daily (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  activity_date DATE NOT NULL,
  rule_version VARCHAR(16) NOT NULL DEFAULT 'v1',
  login_count TINYINT UNSIGNED NOT NULL DEFAULT 0,
  clipboard_score TINYINT UNSIGNED NOT NULL DEFAULT 0,
  image_score TINYINT UNSIGNED NOT NULL DEFAULT 0,
  compiler_score TINYINT UNSIGNED NOT NULL DEFAULT 0,
  comment_score TINYINT UNSIGNED NOT NULL DEFAULT 0,
  kb_score TINYINT UNSIGNED NOT NULL DEFAULT 0,
  total_service_score TINYINT UNSIGNED NOT NULL DEFAULT 0,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_user_activity_daily_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_user_daily (user_id, activity_date, rule_version),
  INDEX idx_daily_date (activity_date)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 2. 知识库资格与准入表
CREATE TABLE IF NOT EXISTS kb_entitlements (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  status ENUM('locked', 'eligible', 'active', 'grace', 'read_only', 'suspended') NOT NULL DEFAULT 'locked',
  score TINYINT UNSIGNED NOT NULL DEFAULT 0,
  login_days_d TINYINT UNSIGNED NOT NULL DEFAULT 0,
  service_score_u TINYINT UNSIGNED NOT NULL DEFAULT 0,
  service_days_s TINYINT UNSIGNED NOT NULL DEFAULT 0,
  time_windows_w TINYINT UNSIGNED NOT NULL DEFAULT 0,
  stat_date_cutoff DATE NOT NULL,
  rule_version VARCHAR(16) NOT NULL DEFAULT 'v1',
  activated_at DATETIME NULL,
  grace_started_at DATETIME NULL,
  restriction_reason VARCHAR(255) NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_entitlements_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 管理员直接开通，不参与活跃度门槛计算
CREATE TABLE IF NOT EXISTS kb_admin_grants (
  user_id BIGINT UNSIGNED NOT NULL PRIMARY KEY,
  granted_by BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_admin_grants_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 用户「直接开通」申请，管理员审核通过后写入 kb_admin_grants
CREATE TABLE IF NOT EXISTS kb_open_applications (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  status ENUM('pending', 'approved', 'rejected') NOT NULL DEFAULT 'pending',
  admin_id BIGINT UNSIGNED NULL,
  admin_note VARCHAR(500) NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at DATETIME NULL,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_open_app_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  INDEX idx_kb_open_app_status (status, created_at),
  INDEX idx_kb_open_app_user (user_id, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 3. 知识库主表 (owner 外键 RESTRICT，杜绝级联误删整库)
CREATE TABLE IF NOT EXISTS knowledge_bases (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  owner_user_id BIGINT UNSIGNED NOT NULL,
  title VARCHAR(120) NOT NULL,
  description VARCHAR(500) NOT NULL DEFAULT '',
  cover_url VARCHAR(512) NOT NULL DEFAULT '',
  visibility ENUM('private', 'unlisted', 'public') NOT NULL DEFAULT 'private',
  discovery_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  public_comments_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  deleted_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_owner FOREIGN KEY (owner_user_id) REFERENCES comment_users(id) ON DELETE RESTRICT,
  INDEX idx_kb_owner (owner_user_id, deleted_at),
  INDEX idx_kb_visibility (visibility, discovery_enabled, deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 4. 知识库成员表
CREATE TABLE IF NOT EXISTS kb_members (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  library_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  role ENUM('manager', 'editor', 'commenter', 'viewer') NOT NULL DEFAULT 'viewer',
  created_by BIGINT UNSIGNED NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_members_lib FOREIGN KEY (library_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  CONSTRAINT fk_kb_members_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_lib_user (library_id, user_id),
  INDEX idx_kb_members_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 5. 文档与目录树表
CREATE TABLE IF NOT EXISTS kb_documents (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  library_id BIGINT UNSIGNED NOT NULL,
  parent_id BIGINT UNSIGNED NULL,
  kind ENUM('document', 'folder') NOT NULL DEFAULT 'document',
  sort_order INT NOT NULL DEFAULT 0,
  access_mode ENUM('inherit', 'members_only', 'restricted') NOT NULL DEFAULT 'inherit',
  version INT UNSIGNED NOT NULL DEFAULT 1,
  current_revision_id BIGINT UNSIGNED NULL,
  published_revision_id BIGINT UNSIGNED NULL,
  external_key VARCHAR(255) NULL,
  deleted_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_docs_lib FOREIGN KEY (library_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  CONSTRAINT fk_kb_docs_parent FOREIGN KEY (parent_id) REFERENCES kb_documents(id) ON DELETE SET NULL,
  UNIQUE KEY uniq_lib_extkey (library_id, external_key),
  INDEX idx_kb_docs_tree (library_id, parent_id, sort_order, deleted_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 6. 单篇与子树受限 ACL 名单表
CREATE TABLE IF NOT EXISTS kb_document_access (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  document_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  role ENUM('editor', 'commenter', 'viewer') NOT NULL DEFAULT 'viewer',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_doc_access_doc FOREIGN KEY (document_id) REFERENCES kb_documents(id) ON DELETE CASCADE,
  CONSTRAINT fk_kb_doc_access_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_doc_user (document_id, user_id),
  INDEX idx_kb_doc_access_user (user_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 7. 不可变修订历史表。全文索引用默认分词器，生产库没有 ngram。
CREATE TABLE IF NOT EXISTS kb_revisions (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  document_id BIGINT UNSIGNED NOT NULL,
  version INT UNSIGNED NOT NULL,
  title VARCHAR(255) NOT NULL,
  markdown MEDIUMTEXT NOT NULL,
  tags JSON NOT NULL,
  source_url VARCHAR(1000) NOT NULL DEFAULT '',
  content_hash CHAR(64) NOT NULL,
  byte_size INT UNSIGNED NOT NULL DEFAULT 0,
  actor_user_id BIGINT UNSIGNED NULL,
  actor_grant_id BIGINT UNSIGNED NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_revisions_doc FOREIGN KEY (document_id) REFERENCES kb_documents(id) ON DELETE CASCADE,
  UNIQUE KEY uniq_doc_version (document_id, version),
  INDEX idx_revisions_created (document_id, created_at),
  -- [1039] 知识库正文是中文 Markdown，默认分词器按空格切词无法检索 CJK
  FULLTEXT KEY ft_revision_search (title, markdown)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 8. 附件元数据与版本关联表
CREATE TABLE IF NOT EXISTS kb_attachments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  library_id BIGINT UNSIGNED NOT NULL,
  document_id BIGINT UNSIGNED NOT NULL,
  owner_user_id BIGINT UNSIGNED NOT NULL,
  uploader_user_id BIGINT UNSIGNED NOT NULL,
  storage_key VARCHAR(255) NOT NULL,
  filename VARCHAR(255) NOT NULL,
  mime_type VARCHAR(128) NOT NULL,
  byte_size INT UNSIGNED NOT NULL,
  status ENUM('staged', 'bound', 'marked_delete') NOT NULL DEFAULT 'staged',
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_att_lib FOREIGN KEY (library_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  CONSTRAINT fk_kb_att_doc FOREIGN KEY (document_id) REFERENCES kb_documents(id) ON DELETE CASCADE,
  INDEX idx_kb_att_owner (owner_user_id, status),
  INDEX idx_kb_att_staged_cleanup (status, created_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS kb_revision_attachments (
  revision_id BIGINT UNSIGNED NOT NULL,
  attachment_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (revision_id, attachment_id),
  CONSTRAINT fk_rev_att_rev FOREIGN KEY (revision_id) REFERENCES kb_revisions(id) ON DELETE CASCADE,
  CONSTRAINT fk_rev_att_att FOREIGN KEY (attachment_id) REFERENCES kb_attachments(id) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 9. 内部与公开评论表
CREATE TABLE IF NOT EXISTS kb_comments (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  library_id BIGINT UNSIGNED NOT NULL,
  document_id BIGINT UNSIGNED NOT NULL,
  revision_id BIGINT UNSIGNED NOT NULL,
  parent_id BIGINT UNSIGNED NULL,
  author_user_id BIGINT UNSIGNED NOT NULL,
  body TEXT NOT NULL,
  byte_size INT UNSIGNED NOT NULL,
  channel ENUM('internal', 'public') NOT NULL DEFAULT 'internal',
  moderation_status ENUM('pending', 'approved', 'spam') NOT NULL DEFAULT 'approved',
  resolved_at DATETIME NULL,
  version INT UNSIGNED NOT NULL DEFAULT 1,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_comments_doc FOREIGN KEY (document_id) REFERENCES kb_documents(id) ON DELETE CASCADE,
  CONSTRAINT fk_kb_comments_user FOREIGN KEY (author_user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  INDEX idx_comments_doc_rev (document_id, revision_id, channel)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 10. 双向文档引用关联表
CREATE TABLE IF NOT EXISTS kb_document_links (
  from_revision_id BIGINT UNSIGNED NOT NULL,
  target_document_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (from_revision_id, target_document_id),
  CONSTRAINT fk_doc_link_rev FOREIGN KEY (from_revision_id) REFERENCES kb_revisions(id) ON DELETE CASCADE,
  CONSTRAINT fk_doc_link_target FOREIGN KEY (target_document_id) REFERENCES kb_documents(id) ON DELETE CASCADE,
  INDEX idx_doc_link_target (target_document_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 11. 分享链接表
CREATE TABLE IF NOT EXISTS kb_share_links (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  library_id BIGINT UNSIGNED NOT NULL,
  target_document_id BIGINT UNSIGNED NULL,
  include_descendants BOOLEAN NOT NULL DEFAULT FALSE,
  token_hash CHAR(64) NOT NULL UNIQUE,
  expires_at DATETIME NULL,
  revoked_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_share_lib FOREIGN KEY (library_id) REFERENCES knowledge_bases(id) ON DELETE CASCADE,
  INDEX idx_kb_share_token (token_hash, revoked_at, expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 12. 普通用户 MCP Grant 与设备授权表 (与管理员 agent_grants 物理隔离)
CREATE TABLE IF NOT EXISTS kb_user_grants (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  client_name VARCHAR(120) NOT NULL DEFAULT 'Personal AI Agent',
  scopes VARCHAR(500) NOT NULL,
  allowed_library_ids JSON NOT NULL,
  expires_at DATETIME NOT NULL,
  last_used_at DATETIME NULL,
  revoked_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_grant_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  INDEX idx_kb_grants_user (user_id, revoked_at),
  INDEX idx_kb_grants_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS kb_device_requests (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  device_code_hash CHAR(64) NOT NULL UNIQUE,
  user_code CHAR(8) NOT NULL,
  client_name VARCHAR(120) NOT NULL,
  requested_scopes VARCHAR(500) NOT NULL,
  status ENUM('pending', 'approved', 'denied', 'expired') NOT NULL DEFAULT 'pending',
  user_id BIGINT UNSIGNED NULL,
  grant_id BIGINT UNSIGNED NULL,
  encrypted_delivery_token TEXT NULL,
  expires_at DATETIME NOT NULL,
  approved_at DATETIME NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT fk_kb_dev_user FOREIGN KEY (user_id) REFERENCES comment_users(id) ON DELETE CASCADE,
  CONSTRAINT fk_kb_dev_grant FOREIGN KEY (grant_id) REFERENCES kb_user_grants(id) ON DELETE CASCADE,
  INDEX idx_kb_dev_user_code (user_code, status, expires_at),
  INDEX idx_kb_dev_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 13. 幂等操作凭证表
CREATE TABLE IF NOT EXISTS kb_mutation_keys (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  user_id BIGINT UNSIGNED NOT NULL,
  grant_id BIGINT UNSIGNED NULL,
  action_type VARCHAR(64) NOT NULL,
  idempotency_key VARCHAR(128) NOT NULL,
  request_hash CHAR(64) NOT NULL,
  result_payload JSON NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uniq_mutation_key (user_id, action_type, idempotency_key),
  INDEX idx_mutation_expiry (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- 14. 个人知识库系统 V1.1 扩展：远程 Streamable HTTP MCP 与 OAuth 2.1 / PKCE 授权表
CREATE TABLE IF NOT EXISTS kb_oauth_clients (
  client_id VARCHAR(64) NOT NULL PRIMARY KEY,
  client_name VARCHAR(120) NOT NULL,
  redirect_uris JSON NOT NULL,
  client_secret_hash VARCHAR(255) NULL,
  is_confidential BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS kb_oauth_codes (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  code_hash CHAR(64) NOT NULL UNIQUE,
  client_id VARCHAR(64) NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  redirect_uri VARCHAR(512) NOT NULL,
  code_challenge VARCHAR(128) NOT NULL,
  code_challenge_method VARCHAR(16) NOT NULL DEFAULT 'S256',
  scopes JSON NOT NULL,
  allowed_library_ids JSON NOT NULL,
  used_at DATETIME NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_oauth_code_client (client_id),
  INDEX idx_oauth_code_user (user_id),
  INDEX idx_oauth_code_exp (expires_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS kb_oauth_refresh_tokens (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT PRIMARY KEY,
  family_id VARCHAR(64) NOT NULL,
  token_hash CHAR(64) NOT NULL UNIQUE,
  grant_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  client_id VARCHAR(64) NOT NULL,
  is_used BOOLEAN NOT NULL DEFAULT FALSE,
  revoked_at DATETIME NULL,
  expires_at DATETIME NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  INDEX idx_oauth_rt_family (family_id),
  INDEX idx_oauth_rt_grant (grant_id),
  INDEX idx_oauth_rt_user (user_id),
  INDEX idx_oauth_rt_expires (expires_at),
  INDEX idx_oauth_rt_revoked (revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;




