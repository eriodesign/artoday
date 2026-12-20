-- Composite and covering indexes for hot frontend list, polling, media ownership,
-- workspace scoping, talent summaries, billing, and reconciliation queries.
-- Each statement adds a single index so db.Migrate handles repeat runs idempotently.

-- 1. ai_assets: media ownership lookups (canvas availability, delete, favorites, community, talents, flowrun, collab)
CREATE INDEX idx_assets_url_user ON ai_assets (url(255), user_id);
-- ai_assets: library pagination, favorites, and group filtering without filesorts
CREATE INDEX idx_assets_user_hidden_id ON ai_assets (user_id, hidden, id);
CREATE INDEX idx_assets_user_hidden_fav_id ON ai_assets (user_id, hidden, favorite, id);
CREATE INDEX idx_assets_user_hidden_group_id ON ai_assets (user_id, hidden, group_name, id);

-- 2. ai_projects & ai_project_folders: workspace/homepage listing without filesort
CREATE INDEX idx_projects_scope_updated ON ai_projects (user_id, team_id, deleted_at, updated_at, id);
CREATE INDEX idx_project_folders_scope_updated ON ai_project_folders (user_id, team_id, updated_at, id);
CREATE INDEX idx_project_folders_team ON ai_project_folders (team_id);

-- 3. ai_flow_runs & ai_flow_run_steps: SSE team events, queue checks, app filter, 2s detail polling
CREATE INDEX idx_flow_runs_team_status_id ON ai_flow_runs (team_id, status, id);
CREATE INDEX idx_flow_runs_user_status_id ON ai_flow_runs (user_id, status, id);
CREATE INDEX idx_flow_runs_user_app_id ON ai_flow_runs (user_id, app_id, id);
CREATE INDEX idx_flow_runs_project_id ON ai_flow_runs (project_id, id);
CREATE INDEX idx_steps_run_active ON ai_flow_run_steps (run_id, superseded, id);
CREATE INDEX idx_steps_item_active ON ai_flow_run_steps (item_id, superseded, id);

-- 4. ai_talents & ai_talent_assets: talent library and approved view summaries without filesort
CREATE INDEX idx_talents_user_updated ON ai_talents (user_id, updated_at, id);
CREATE INDEX idx_talent_assets_approved ON ai_talent_assets (talent_id, status, kind, is_canonical, id);

-- 5. Billing, usage, holds, and gateway reconciliation view (runs every 5 min + BM page)
CREATE INDEX idx_credit_tx_reason_hold ON ai_credit_transactions (reason, hold_id, user_id, delta);
CREATE INDEX idx_credit_tx_reason_created ON ai_credit_transactions (reason, created_at, delta);
CREATE INDEX idx_usage_user_time_kind_credits ON ai_usage_records (user_id, recorded_at, kind, credits);
CREATE INDEX idx_usage_recorded_credits ON ai_usage_records (recorded_at, credits);
CREATE INDEX idx_holds_user_ref ON ai_credit_holds (user_id, ref_type, ref_key, status);
CREATE INDEX idx_gateway_receipts_hold_created ON ai_gateway_receipts (hold_id, created_at);

-- 6. Workspaces, enterprise accounts, notifications, collab work items & community filtered tabs
CREATE INDEX idx_team_members_user_role_team ON ai_team_members (user_id, role, team_id);
CREATE INDEX idx_enterprise_accounts_user_active ON ai_enterprise_accounts (user_id, removed_at, enterprise_id, role, home_team_id);
CREATE INDEX idx_notifications_user_read_id ON ai_notifications (user_id, read_at, id);
CREATE INDEX idx_notifications_user_id ON ai_notifications (user_id, id);
CREATE INDEX idx_work_outputs_work_id_cover ON ai_work_outputs (work_id, id, current_id, decision);
CREATE INDEX idx_work_comments_open ON ai_work_comments (work_id, parent_id, status, id);
CREATE INDEX idx_work_items_due_status ON ai_work_items (due_notified_at, status, due_at, id);
CREATE INDEX idx_canvas_versions_canvas_id ON ai_canvas_versions (canvas_id, id);
CREATE INDEX idx_community_kind_feed ON ai_community_posts (removed_at, kind, id);
CREATE INDEX idx_community_access_feed ON ai_community_posts (removed_at, access_mode, id);
