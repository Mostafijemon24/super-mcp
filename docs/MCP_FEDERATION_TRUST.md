# Federation trust

Trust levels are `UNTRUSTED`, `REVIEWED`, and `TRUSTED`. The default is `UNTRUSTED`.

The only transitions are `UNTRUSTED → REVIEWED` and `REVIEWED → TRUSTED`. Each one is an administrative call to `mcp.federation.trust.set` and is audited with the actor and reason. A server cannot declare itself trusted, and discovery instructions cannot change the level.

Trust is stored on the organization's server row. Another organization can register the same endpoint and keep it untrusted.

`TRUSTED` still passes through authorization, policy, and approval. The risk classifier does not read the trust level as a reason to allow a call.
