-- Recover only runs owned by this server instance (hostname and port).
-- This keeps live and mock servers sharing a database from claiming each other's work.
ALTER TABLE `ai_flow_runs`
  ADD COLUMN `runner` VARCHAR(64) NOT NULL DEFAULT '' AFTER `user_id`;
