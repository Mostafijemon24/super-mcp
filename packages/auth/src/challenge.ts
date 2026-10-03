/**
 * WWW-Authenticate challenge construction (§20).
 *
 * When the MCP server returns 401, it MUST point the client at its protected
 * resource metadata so the client can discover the authorization server and
 * begin the OAuth flow automatically (one-click / zero-hassle). We also emit
 * `error` / `scope` hints for re-auth and scope-escalation cases.
 */
export interface ChallengeInput {
  readonly resourceMetadataUrl: string;
  readonly error?: "invalid_token" | "insufficient_scope";
  readonly errorDescription?: string;
  readonly requiredScopes?: readonly string[];
}

function quote(value: string): string {
  // Escape double quotes / backslashes per RFC 7235 quoted-string rules.
  return value.replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

export function buildWwwAuthenticate(input: ChallengeInput): string {
  const params: string[] = [`resource_metadata="${quote(input.resourceMetadataUrl)}"`];
  if (input.error) params.push(`error="${quote(input.error)}"`);
  if (input.errorDescription) {
    params.push(`error_description="${quote(input.errorDescription)}"`);
  }
  if (input.requiredScopes && input.requiredScopes.length > 0) {
    params.push(`scope="${quote(input.requiredScopes.join(" "))}"`);
  }
  return `Bearer ${params.join(", ")}`;
}
