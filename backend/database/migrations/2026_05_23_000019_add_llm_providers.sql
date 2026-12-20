-- Add providers that ship with first-class worker implementations.
-- Re-runnable: INSERT IGNORE skips rows whose `name` already exists.
INSERT IGNORE INTO `ai_providers` (`name`, `kind`, `display_name`, `priority`, `status`) VALUES
  ('anthropic',  'llm',   'Anthropic Claude',   105, 'active'),
  ('deepseek',   'llm',   'DeepSeek',           115, 'active'),
  ('google',     'multi', 'Google AI Studio',   125, 'active'),
  ('volcengine', 'video', '火山引擎 / Seedance', 135, 'active');

-- Demote the legacy `google_imagen` row — the unified `google` provider above
-- covers Imagen + Gemini + Nano Banana through a single API key. Disable so
-- the UI doesn't show two Google entries.
UPDATE `ai_providers` SET `status` = 'disabled' WHERE `name` = 'google_imagen';
