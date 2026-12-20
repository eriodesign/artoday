-- Register the 算汐 hosted model gateway (https://api.suanxi.app) as the
-- highest-priority unified multi-modal AI provider (LLM + Vision + Image + Video).
-- The provider id predates the gateway's current name and is kept for compatibility.
INSERT IGNORE INTO `ai_providers` (`name`, `kind`, `display_name`, `priority`, `status`, `manifest_json`) VALUES
  (
    'ifashop_rust_ai',
    'multi',
    '算汐',
    10,
    'active',
    JSON_OBJECT('base_url', 'https://api.suanxi.app', 'protocols', JSON_ARRAY('openai-chat', 'openai-responses', 'openai-images', 'anthropic-messages', 'async-videos'))
  );
