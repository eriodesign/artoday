-- Persistent MCP workspace grants and per-agent 1-year tokens (dev/prod isolated)

CREATE TABLE IF NOT EXISTS ai_mcp_grants (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    user_id BIGINT UNSIGNED NOT NULL,
    workspace_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
    env VARCHAR(16) NOT NULL,
    origin VARCHAR(255) NOT NULL,
    port INT UNSIGNED NOT NULL,
    pairing_code_enc TEXT NOT NULL,
    relay_key_hash CHAR(64) NOT NULL,
    expires_ms BIGINT UNSIGNED NOT NULL,
    expires_at DATETIME NOT NULL,
    revoked_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    KEY idx_mcp_grants_owner (user_id, workspace_id, origin, revoked_at),
    KEY idx_mcp_grants_relay (relay_key_hash)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS ai_mcp_agents (
    id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
    grant_id BIGINT UNSIGNED NOT NULL,
    user_id BIGINT UNSIGNED NOT NULL,
    workspace_id BIGINT UNSIGNED NOT NULL DEFAULT 0,
    agent_uid CHAR(36) NOT NULL,
    env VARCHAR(16) NOT NULL,
    origin VARCHAR(255) NOT NULL,
    client VARCHAR(48) NOT NULL,
    name VARCHAR(64) NOT NULL,
    token_prefix VARCHAR(24) NOT NULL,
    token_hash CHAR(64) NOT NULL,
    expires_ms BIGINT UNSIGNED NOT NULL,
    expires_at DATETIME NOT NULL,
    last_seen_at DATETIME NULL,
    revoked_at DATETIME NULL,
    created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
    PRIMARY KEY (id),
    UNIQUE KEY uniq_mcp_agent_uid (agent_uid),
    UNIQUE KEY uniq_mcp_agent_token (token_hash),
    KEY idx_mcp_agents_grant (grant_id, revoked_at),
    KEY idx_mcp_agents_owner (user_id, workspace_id, origin, revoked_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
