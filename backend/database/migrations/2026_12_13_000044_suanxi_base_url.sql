-- Point the hosted gateway provider at its current base URL. Keep the provider
-- identifier and existing credential associations.
UPDATE ai_providers
SET manifest_json = JSON_SET(manifest_json, '$.base_url', 'https://api.suanxi.app')
WHERE name = 'ifashop_rust_ai'
  AND JSON_UNQUOTE(JSON_EXTRACT(manifest_json, '$.base_url')) <> 'https://api.suanxi.app';
