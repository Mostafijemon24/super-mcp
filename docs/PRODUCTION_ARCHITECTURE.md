# Production architecture

```
USER / AI
    │
    ▼
PLANNER (Phase 20, unchanged)
    │
    ▼
PLAN
    │
AUTH + POLICY + APPROVAL
    │
    ▼
DURABLE EXECUTION
    │
POSTGRES QUEUE (SKIP LOCKED)
    │
WORKER + LEASE + FENCING TOKEN
    │
TOOL EFFECT / ToolExecutor boundary
    │
VERIFICATION
    │
DURABLE RESULT + USAGE EVENT
    │
APPEND-ONLY AUDIT
    │
METRICS + ALERT EVENTS
    │
LOGICAL BACKUP
```

The worker is not a privilege bypass. Every mutation re-reads authorization, policy, approval, plan hash, capability hash, and the exact target before the provider call.

Environments are `development`, `test`, `staging`, and `production` on the process config. Hostname is not consulted. A staging process cannot submit a production resource.

Optional provider credentials are not required for process start or readiness. A missing database, queue, config, or secret provider fails readiness.

System workers are created only by `createSystemWorker(organizationId)`. A caller cannot pass `SYSTEM_CONTEXT`. The system worker is still confined to that organization and still revalidates approval.
