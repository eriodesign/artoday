-- Team work is separate from projects and personal run history. Never infer the
-- workspace of an old run. All references here are internal numeric IDs.
CREATE TABLE IF NOT EXISTS ai_team_groups (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  team_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(80) NOT NULL,
  UNIQUE KEY group_name (team_id,name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_team_group_members (
  group_id BIGINT UNSIGNED NOT NULL,
  team_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  is_lead TINYINT NOT NULL DEFAULT 0,
  is_primary TINYINT NOT NULL DEFAULT 0,
  primary_user BIGINT UNSIGNED GENERATED ALWAYS AS (IF(is_primary,user_id,NULL)) STORED,
  PRIMARY KEY (group_id,user_id),
  UNIQUE KEY primary_group (team_id,primary_user),
  KEY member_groups (team_id,user_id,is_lead)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_campaigns (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  team_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(120) NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  UNIQUE KEY campaign_name (team_id,name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_items (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  team_id BIGINT UNSIGNED NOT NULL,
  group_id BIGINT UNSIGNED NULL,
  campaign_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  assignee_id BIGINT UNSIGNED NOT NULL,
  reviewer_id BIGINT UNSIGNED NULL,
  requires_review TINYINT NOT NULL,
  title VARCHAR(191) NOT NULL,
  brief TEXT NOT NULL,
  priority VARCHAR(16) NOT NULL DEFAULT 'normal',
  status VARCHAR(24) NOT NULL,
  blocker VARCHAR(500) NOT NULL DEFAULT '',
  due_at DATETIME NULL,
  due_notified_at DATETIME NULL,
  completed_at DATETIME NULL,
  head_id BIGINT UNSIGNED NULL,
  delivery_id BIGINT UNSIGNED NULL,
  latest_run_id BIGINT UNSIGNED NULL,
  revision BIGINT UNSIGNED NOT NULL DEFAULT 1,
  client_request_id VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY create_once (team_id,created_by,client_request_id),
  KEY team_activity (team_id,updated_at,id),
  KEY group_activity (team_id,group_id,updated_at),
  KEY assigned (team_id,assignee_id,status,updated_at),
  KEY grouped_work (team_id,campaign_id,updated_at),
  KEY work_state (team_id,status,updated_at),
  KEY review_queue (team_id,reviewer_id,status),
  KEY due (due_notified_at,due_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_participants (
  work_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (work_id,user_id),
  KEY user_work (user_id,work_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_instances (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  work_id BIGINT UNSIGNED NOT NULL,
  app_id VARCHAR(128) NOT NULL,
  app_path VARCHAR(512) NOT NULL,
  template_version INT UNSIGNED NULL,
  template_json JSON NULL,
  label VARCHAR(191) NOT NULL,
  project_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  KEY work_apps (work_id,id),
  KEY project_work (project_id,work_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- branch_user=0 is the main shared draft. A proposal never changes it.
CREATE TABLE IF NOT EXISTS ai_work_drafts (
  instance_id BIGINT UNSIGNED NOT NULL,
  branch_user BIGINT UNSIGNED NOT NULL DEFAULT 0,
  target_version_id BIGINT UNSIGNED NOT NULL DEFAULT 0, -- isolate edits for one rendition
  revision BIGINT UNSIGNED NOT NULL,
  base_head BIGINT UNSIGNED NULL,
  draft_json JSON NOT NULL,
  updated_by BIGINT UNSIGNED NOT NULL,
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  PRIMARY KEY (instance_id,branch_user,target_version_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  work_id BIGINT UNSIGNED NOT NULL,
  instance_id BIGINT UNSIGNED NOT NULL,
  parent_id BIGINT UNSIGNED NULL,
  source_id BIGINT UNSIGNED NULL,
  run_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  kind VARCHAR(24) NOT NULL,
  note VARCHAR(500) NOT NULL DEFAULT '',
  draft_json JSON NOT NULL,
  manifest_json JSON NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY work_versions (work_id,id),
  KEY run_versions (run_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_outputs (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  work_id BIGINT UNSIGNED NOT NULL,
  instance_id BIGINT UNSIGNED NOT NULL,
  slot VARCHAR(120) NOT NULL,
  current_id BIGINT UNSIGNED NULL,
  decision VARCHAR(12) NOT NULL DEFAULT 'pending',
  UNIQUE KEY instance_slot (instance_id,slot),
  KEY work_output (work_id,current_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_output_versions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  output_id BIGINT UNSIGNED NOT NULL,
  work_id BIGINT UNSIGNED NOT NULL,
  run_id BIGINT UNSIGNED NULL,
  item_index INT NOT NULL,
  value_index INT NOT NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  value_json JSON NOT NULL,
  created_at DATETIME(3) DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY run_output (run_id,item_index,value_index),
  KEY work_results (work_id,output_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

-- work_id=0 denotes an explicit team library publication.
CREATE TABLE IF NOT EXISTS ai_work_assets (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  team_id BIGINT UNSIGNED NOT NULL,
  work_id BIGINT UNSIGNED NOT NULL,
  asset_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  label VARCHAR(191) NOT NULL,
  category VARCHAR(48) NOT NULL DEFAULT '',
  media_type VARCHAR(24) NOT NULL,
  url TEXT NOT NULL,
  url_hash BINARY(32) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY attachment (team_id,work_id,url_hash),
  KEY asset_links (asset_id),
  KEY team_files (team_id,work_id,id),
  KEY file_links (url_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_comments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  work_id BIGINT UNSIGNED NOT NULL,
  version_id BIGINT UNSIGNED NULL,
  output_version_id BIGINT UNSIGNED NULL,
  parent_id BIGINT UNSIGNED NULL,
  created_by BIGINT UNSIGNED NOT NULL,
  assigned_to BIGINT UNSIGNED NULL,
  resolved_version_id BIGINT UNSIGNED NULL,
  body VARCHAR(2000) NOT NULL,
  anchor_json JSON NOT NULL,
  mentions_json JSON NOT NULL,
  required TINYINT NOT NULL DEFAULT 0,
  status VARCHAR(16) NOT NULL DEFAULT 'open',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  updated_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY threads (work_id,id),
  KEY unresolved (work_id,required,status),
  KEY assigned_notes (assigned_to,status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_reviews (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  work_id BIGINT UNSIGNED NOT NULL,
  version_id BIGINT UNSIGNED NOT NULL,
  submitted_by BIGINT UNSIGNED NOT NULL,
  reviewer_id BIGINT UNSIGNED NOT NULL,
  status VARCHAR(16) NOT NULL DEFAULT 'pending',
  note VARCHAR(500) NOT NULL DEFAULT '',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY work_rounds (work_id,id),
  KEY inbox (reviewer_id,status)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_review_items (
  review_id BIGINT UNSIGNED NOT NULL,
  output_version_id BIGINT UNSIGNED NOT NULL,
  decision VARCHAR(12) NOT NULL DEFAULT 'pending',
  decided_by BIGINT UNSIGNED NULL,
  decided_at DATETIME NULL,
  reason VARCHAR(500) NOT NULL DEFAULT '',
  PRIMARY KEY (review_id,output_version_id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_work_events (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  team_id BIGINT UNSIGNED NOT NULL,
  work_id BIGINT UNSIGNED NULL,
  actor_id BIGINT UNSIGNED NULL,
  kind VARCHAR(48) NOT NULL,
  detail VARCHAR(500) NOT NULL DEFAULT '',
  target_id BIGINT UNSIGNED NULL,
  agent VARCHAR(100) NOT NULL DEFAULT '',
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY team_cursor (team_id,id),
  KEY work_events (work_id,id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

CREATE TABLE IF NOT EXISTS ai_notifications (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  team_id BIGINT UNSIGNED NOT NULL,
  event_id BIGINT UNSIGNED NOT NULL,
  user_id BIGINT UNSIGNED NOT NULL,
  read_at DATETIME NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY user_event (user_id,event_id),
  KEY user_messages (team_id,user_id,id),
  KEY user_unread (team_id,user_id,read_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;

ALTER TABLE ai_flow_runs
  ADD COLUMN team_id BIGINT UNSIGNED NULL,
  ADD COLUMN work_id BIGINT UNSIGNED NULL,
  ADD COLUMN work_version_id BIGINT UNSIGNED NULL,
  ADD COLUMN parent_run_id BIGINT UNSIGNED NULL,
  ADD COLUMN client_request_id VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NULL,
  ADD COLUMN target_output_id BIGINT UNSIGNED NULL,
  ADD COLUMN work_synced_at DATETIME NULL,
  ADD UNIQUE KEY run_once (user_id,team_id,client_request_id),
  ADD KEY team_runs (team_id,user_id,id),
  ADD KEY work_runs (work_id,id),
  ADD KEY team_sync (work_synced_at,status,team_id);
