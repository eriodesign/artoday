-- Workflow → App mode. When `is_app=1`, the canvas chrome hides and a
-- simple form is rendered against `app_config_json` so non-builders (运营 /
-- 设计师) can re-run the flow without seeing the graph.
--
-- app_config_json shape (all fields optional; sensible defaults derived from
-- graph if absent):
--
--   {
--     "title": "...",
--     "description": "...",
--     "exposed_inputs": [
--       { "node_key": "brief", "field_key": "text", "label": "Brief", "kind": "textarea" }
--     ],
--     "output_node_keys": ["export_1", "save_2"]
--   }
ALTER TABLE `ai_workflows`
  ADD COLUMN `is_app` TINYINT(1) NOT NULL DEFAULT 0 AFTER `name`,
  ADD COLUMN `app_config_json` JSON NULL AFTER `is_app`;
