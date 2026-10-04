-- Phase 22 continuation. Resource identity must survive a worker restart.
-- 0010 is already applied and is not edited.

ALTER TABLE control_executions
  ADD COLUMN resources jsonb NOT NULL DEFAULT '[]'::jsonb;
