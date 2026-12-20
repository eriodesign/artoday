-- Immutable revisions keep queued work on its confirmed tariff.
CREATE TABLE IF NOT EXISTS ai_credit_pricing (
    revision BIGINT UNSIGNED PRIMARY KEY,
    settings JSON NOT NULL,
    actor_id BIGINT UNSIGNED NULL,
    created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP
);
INSERT IGNORE INTO ai_credit_pricing (revision, settings)
VALUES (1, '{"base":1,"overrides":{}}');
