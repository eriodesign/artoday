-- Add total_credits_used to workflow_runs so the run-history list can show
-- "cost of this run" without re-summing per-node rows.
ALTER TABLE `ai_workflow_runs`
  ADD COLUMN `total_credits_used` DECIMAL(10,4) NOT NULL DEFAULT 0 AFTER `error_text`;

-- Add scope='partial' to runs (matches frontend WorkflowRunDTO). The single-
-- node re-run path uses 'single' already; 'partial' covers "run from this
-- node downstream" which we'll wire up in v1.1.
ALTER TABLE `ai_workflow_runs`
  MODIFY `scope` ENUM('full','single','partial') NOT NULL DEFAULT 'full';
