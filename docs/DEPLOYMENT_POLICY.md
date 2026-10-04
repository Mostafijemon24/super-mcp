# Deployment policy

`deployment.plan` is read-only. It returns `PLAN_CREATED` and does not call `UpdateService`.

`deployment.execute` is a mutation. Tool risk is `HIGH` for both staging and production, because the executor evaluates risk on the tool, not on the environment field. Both environments therefore require approval. Production is not a special bypass, and staging is not an unsafe bypass.

The approval object must match:

- binding id, environment, and risk `HIGH`
- commit SHA and workflow run id
- AWS account, region, cluster ARN, and service ARN
- current task definition (the live service at execution time)
- target task definition and image digest

Changing the commit, the task definition, or the live service after approval returns `CONFLICT`. An approval for one repository, commit, or service does not authorize another.

Production requires `workflowRunId`. Staging may omit it. When a run id is present it must belong to the bound repository, have `head_sha` equal to the requested commit, and have conclusion `success`. A run in another repository is `NOT_FOUND`. A different head SHA is `CONFLICT`. Any other conclusion is `BLOCKED`. Super MCP does not pick a different successful run.

Every recorded GitHub check for the commit must be `completed` with conclusion `success`, `skipped`, or `neutral`. Zero checks are `BLOCKED`. There is no named required-check list.

The same organization, binding, commit, task definition, and environment produce one deployment row. A replay returns that row and does not call `UpdateService` again.

A second in-flight deployment to the same organization, AWS connection, region, cluster, and service returns `CONFLICT`. The lock is a database row with a 15-minute expiry, not process memory. `PENDING_VERIFICATION` keeps the lock. Terminal states release it.
