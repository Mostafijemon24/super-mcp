# Media policy

Media does not add a second policy engine. `DefaultPolicyEngine` still decides tool allow, deny, and the executor approval gate. Image spend is `assessMediaSpend` in the registry policy module, and `MediaService` calls it before provider execution.

## Permissions

- `media.read` — job status
- `media.generate` — generation and cancellation
- `media.transform` — internal transforms
- `media.artifact.read` — inspect, get, and verify
- `media.provider.manage` — connection test

`VIEWER`, `OPERATOR`, and `DEVELOPER` receive `media.read` and `media.artifact.read`. `MANAGER` receives all five. `OWNER` and `ADMIN` already hold every permission. A missing permission is `UNAUTHORIZED` from `AuthorizationService`. `tools/list` hides tools the principal cannot call.

Tool risk for generation is `MEDIUM`, so a cheap single image is not blocked by the generic high-risk approval gate. The spend function adds the approval requirement when the operation needs it.

## Spend decision order

1. A non-integer or negative estimate is `MEDIA_COST_LIMIT_EXCEEDED` (`unknown_cost`).
2. An output count below 1 or above the tenant maximum is `VALIDATION`.
3. A long edge above the tenant maximum is `VALIDATION`.
4. An estimate above `maxCostPerOperationMinor` is `MEDIA_COST_LIMIT_EXCEEDED`.
5. Daily spend or daily job count over the tenant cap is `MEDIA_QUOTA_EXCEEDED`.
6. Too many queued, running, or verifying jobs is `MEDIA_QUOTA_EXCEEDED`.
7. An estimate above `approvalCostMinor`, an output count above 1, or a long edge of at least 2048 requires approval.
8. Otherwise the operation is allowed.

The caller cannot raise these limits. `allowedProviders` on the service can drop a provider before the call.

## Approval binding

The approval must match the organization, provider, capability, model, prompt hash, size, output count, estimated cost, risk, and `policyVersion`. It is checked before the job runs and again immediately before the provider call. An approval for one image does not authorize a different prompt, size, model, count, provider, or cost.

## External data

Phase 18 transforms do not upload a private artifact to an external provider. That would be a separate data-transfer operation and is not implemented.
