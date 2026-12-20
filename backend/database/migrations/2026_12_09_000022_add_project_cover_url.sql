-- Board projects set their cover to the latest generated image URL directly
-- (no ai_assets row needed). Re-runs are safe: migrate.go ignores
-- "Duplicate column" errors.
ALTER TABLE `ai_projects`
  ADD COLUMN `cover_url` VARCHAR(1024) NULL AFTER `cover_asset_id`;
