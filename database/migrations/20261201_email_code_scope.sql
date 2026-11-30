-- Older installs keyed only on email. Register and reset codes for the same
-- address must be stored as separate rows. This file does not create the table;
-- pnpm db:migrate applies database/schema.sql, and this script is for databases
-- that still follow the manual migrations directory.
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
