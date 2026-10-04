import type { BrowserCredentialSource } from "./service.js";

/** Runtime-only vault reveal. The browser tool never returns the secret. */
export function credentialSourceFromVault(vault: {
  reveal(id: string, organizationId: string): Promise<string | undefined>;
}): BrowserCredentialSource {
  return {
    reveal(organizationId, credentialId) {
      return vault.reveal(credentialId, organizationId);
    },
  };
}
