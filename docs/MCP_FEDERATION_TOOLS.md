# Federation tools

`tools/list` results are normalized into an external tool record:

- external name
- bounded description
- schema and SHA-256 schema hash
- independent risk
- status
- registry id `external.<12 hex of the server id>.<name segments>`

Schemas are rejected when they exceed 32,000 bytes, depth 8, 80 properties, 40 enum values, or contain `$ref` or a cycle. Descriptions are length-limited. Control characters are stripped. The remaining text, including a malicious instruction, is kept as untrusted metadata.

Annotations such as `readOnlyHint` are not security classifications.

`ExternalToolRiskAnalyzer` behavior is `classifyTool`:

- shell, SQL, credential export, generic HTTP, filesystem, and browser-control names or fields are `BLOCKED` and cannot be enabled
- destructive names such as `delete_account` are `HIGH`
- a name such as `deletePreview` is `REVIEW_REQUIRED`
- create and update names are `MEDIUM` and stay disabled
- `list_`, `get_`, `read_`, `search_`, `describe_`, and `inspect_` names are `LOW` only when the description is not suspicious
- a suspicious description forces `REVIEW_REQUIRED`
- anything else is `REVIEW_REQUIRED`

A schema or server-version change marks the tool `STALE` and disables it. A description change marks it `REVIEW_REQUIRED` and disables it. A removed tool is disabled. Reappearing with a new schema does not restore the old enablement.

Native tools are never replaced. `wordpress.site.get` stays the native handler. The external tool, if reviewed later, keeps the namespaced id.

Caller arguments cannot set `organizationId`, `actorId`, `approvalId`, `connectionId`, `approved`, `policy`, `endpoint`, `baseUrl`, `host`, `port`, `proxy`, `command`, or `url`.
