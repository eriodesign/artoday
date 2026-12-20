-- 20,000 multi-byte characters can exceed MySQL TEXT for user-created prompts.
ALTER TABLE ai_prompts MODIFY COLUMN content MEDIUMTEXT NOT NULL;
