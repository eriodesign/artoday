CREATE TABLE IF NOT EXISTS ai_app_pins (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    app_key VARBINARY(128) NOT NULL,
    PRIMARY KEY (id),
    UNIQUE KEY user_app (user_id, app_key),
    KEY user_order (user_id, id)
) ENGINE=InnoDB;
