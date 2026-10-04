# Plan verification

A read step uses verification state `NOT_REQUIRED` or the tool's own check. `verified` success text from a provider is not enough.

Mutation tools that declare `verify` must pass it. `ToolExecutor` turns a failed check into `VERIFICATION_FAILED`, and the plan is not `COMPLETED`.

If a mutation has no verification strategy, the default policy blocks it. `allowUnverifiedMutations` can permit it, and the step remains unverified rather than claimed verified.

An output of `{ state: "UNKNOWN" }` stops the plan and does not schedule another mutation.
