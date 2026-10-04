# Deployment limitations

Phase 14 deploys one AWS ECS service by changing its task definition. It does not:

- deploy Cloudflare Workers or any other Cloudflare resource
- roll back, recover, shift traffic, or run blue/green or canary
- build or push container images
- generate task definitions
- run Terraform, shell, SSH, or kubectl
- accept a branch, tag, `latest`, `main`, or pull request number as the source
- accept a mutable image tag, including on staging
- modify ECS deployment configuration or enable circuit-breaker rollback
- prove cryptographic build provenance
- retry `UpdateService` after an uncertain result; that result stays `PENDING_VERIFICATION` until a later verify
- treat an empty GitHub check suite as success
- make staging skip approval; both environments are `HIGH` and require approval
- delete the customer IAM role or Cloudflare token on disconnect (unchanged from Phase 13)

`PENDING_VERIFICATION` holds the service lock until the deployment reaches a terminal state or the lock expires after 15 minutes. A replay of the same commit and task definition returns the stored row, including a failed one, and does not start a second mutation.

The gateway enables this vertical only when both the GitHub App and the AWS platform credentials are configured. Otherwise it logs that ECS deployment execution is not enabled and does not simulate a deployment.
