package main

import (
	"context"
	"database/sql"
	"fmt"
	"time"
)

// Only used when migrating the original, non-draining Supervisor service.
// Unknown ownership or an unavailable ledger must prevent retirement.
func legacyIdle(conn *sql.DB) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var flows, nodes, workflows, prompts, holds int
	err := conn.QueryRowContext(ctx, `SELECT
 (SELECT COUNT(*) FROM ai_flow_runs WHERE status IN ('queued','running')),
 (SELECT COUNT(*) FROM ai_canvas_jobs WHERE status='running'),
 (SELECT COUNT(*) FROM ai_workflow_runs WHERE status IN ('running','queued')),
 (SELECT COUNT(*) FROM ai_prompt_runs WHERE status='pending' AND created_at>NOW()-INTERVAL 1 HOUR),
 (SELECT COUNT(*) FROM ai_credit_holds WHERE status='open')`).Scan(&flows, &nodes, &workflows, &prompts, &holds)
	if err != nil {
		return err
	}
	if flows+nodes+workflows+prompts+holds > 0 {
		return fmt.Errorf("legacy still busy: flows=%d nodes=%d workflows=%d prompts=%d holds=%d", flows, nodes, workflows, prompts, holds)
	}
	return nil
}
