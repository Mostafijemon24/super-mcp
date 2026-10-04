# Plan execution

`PlanExecutor` loads the plan for the caller's organization and actor. Another tenant receives `NOT_FOUND` and no tool call.

Before the first call it checks expiry, policy version, capability version, schema hash, and the plan hash. A high-risk or mutation plan stays `APPROVAL_REQUIRED` until the approval matches that hash. No step runs before that approval.

Ready reads with no shared resource may run together when `allowParallelReads` is on. Mutations run one at a time. Two plans that name the same resource key use a fail-fast lock; the second plan receives `CONFLICT`.

Each attempt is appended. A completed step is not run again. A completed plan returns its stored result.

Cancellation marks steps that have not started as `CANCELED`. It does not reverse a finished mutation.

If the process stops after a completed step, a later `planner.execute` continues with the remaining steps.
