-- A final image is identified by the run and its immutable item/value slot.
-- Never copy media, move an asset or change a work delivery to add feedback.
CREATE TABLE IF NOT EXISTS ai_image_feedback (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  team_id BIGINT UNSIGNED NOT NULL,
  run_id BIGINT UNSIGNED NOT NULL,
  image_key VARCHAR(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  image_number INT UNSIGNED NOT NULL,
  actor_id BIGINT UNSIGNED NOT NULL,
  action ENUM('comment','approved','changes','reply') NOT NULL,
  body VARCHAR(2000) NOT NULL,
  point_json JSON NULL,
  request_key VARCHAR(80) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY image_thread (team_id,run_id,image_key,id),
  UNIQUE KEY dedup (team_id,actor_id,request_key)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4;
