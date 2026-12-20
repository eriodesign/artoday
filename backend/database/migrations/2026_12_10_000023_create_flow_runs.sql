-- Each server run applies a graph to a batch of items, one per image.
-- A row per step isolates parallel branches. A rerun marks downstream steps as superseded.
-- Re-runnable: IF NOT EXISTS guards the table creates.
CREATE TABLE IF NOT EXISTS `ai_flow_runs` (
  `id`            BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `user_id`       BIGINT UNSIGNED NOT NULL,
  `project_id`    BIGINT UNSIGNED NULL,
  `app_id`        VARCHAR(64)  NOT NULL DEFAULT '',
  `title`         VARCHAR(191) NOT NULL DEFAULT '',
  `graph_json`    JSON         NOT NULL,
  `inputs_json`   JSON         NOT NULL,
  `meta_json`     JSON         NULL,
  `status`        VARCHAR(20)  NOT NULL DEFAULT 'queued',
  `total`         INT          NOT NULL DEFAULT 0,
  `done_count`    INT          NOT NULL DEFAULT 0,
  `failed_count`  INT          NOT NULL DEFAULT 0,
  `cost_usd`      DECIMAL(10,4) NOT NULL DEFAULT 0,
  `estimate_usd`  DECIMAL(10,4) NOT NULL DEFAULT 0,
  `max_cost_usd`  DECIMAL(10,4) NOT NULL DEFAULT 0,
  `error`         TEXT         NULL,
  `created_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP,
  `started_at`    DATETIME     NULL,
  `finished_at`   DATETIME     NULL,
  `updated_at`    DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  KEY `idx_flow_runs_user` (`user_id`, `created_at`),
  KEY `idx_flow_runs_status` (`status`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_flow_run_items` (
  `id`             BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `run_id`         BIGINT UNSIGNED NOT NULL,
  `item_index`     INT          NOT NULL,
  `status`         VARCHAR(20)  NOT NULL DEFAULT 'queued',
  `review_status`  VARCHAR(20)  NOT NULL DEFAULT 'pending',
  `inputs_json`    JSON         NOT NULL,
  `overrides_json` JSON         NULL,
  `final_json`     JSON         NULL,
  `qa_json`        JSON         NULL,
  `error`          TEXT         NULL,
  `attempts`       INT          NOT NULL DEFAULT 0,
  `cost_usd`       DECIMAL(10,4) NOT NULL DEFAULT 0,
  `started_at`     DATETIME     NULL,
  `finished_at`    DATETIME     NULL,
  `updated_at`     DATETIME     NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uniq_run_item` (`run_id`, `item_index`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS `ai_flow_run_steps` (
  `id`           BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  `run_id`       BIGINT UNSIGNED NOT NULL,
  `item_id`      BIGINT UNSIGNED NOT NULL,
  `ref`          VARCHAR(64)  NOT NULL,
  `tool`         VARCHAR(64)  NOT NULL,
  `name`         VARCHAR(191) NOT NULL DEFAULT '',
  `status`       VARCHAR(20)  NOT NULL,
  `attempt`      INT          NOT NULL DEFAULT 1,
  `superseded`   TINYINT(1)   NOT NULL DEFAULT 0,
  `args_json`    JSON         NULL,
  `outputs_json` JSON         NULL,
  `text`         MEDIUMTEXT   NULL,
  `result_json`  JSON         NULL,
  `cost_usd`     DECIMAL(10,4) NOT NULL DEFAULT 0,
  `error`        TEXT         NULL,
  `started_at`   DATETIME     NULL,
  `finished_at`  DATETIME     NULL,
  PRIMARY KEY (`id`),
  KEY `idx_steps_item` (`item_id`, `ref`),
  KEY `idx_steps_run` (`run_id`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
