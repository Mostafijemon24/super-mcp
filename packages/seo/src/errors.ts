import { AppError, Errors } from "@super-mcp/core";

/**
 * SEO-specific error helpers (§47). These reuse the frozen AppError taxonomy —
 * there is no parallel error system. They exist only to attach consistent,
 * sanitized details for the SEO-specific failure shapes.
 */
export const SeoErrors = {
  /**
   * A requested URL does not belong to the selected website's domain (§14, §51,
   * §64 scenario 5). Mapped to VALIDATION so transports return 422.
   */
  targetNotAllowed(url: string, allowedDomain: string): AppError {
    return Errors.validation(
      `Target URL is not within the selected website (${allowedDomain})`,
      { reason: "target_not_allowed", url, allowedDomain },
    );
  },

  /**
   * An external provider (PageSpeed / Search Console) is not configured at the
   * platform level. Uses EXTERNAL_CREDENTIAL_REQUIRED — this is PROVIDER-level
   * config, not a tenant connection.
   */
  providerNotConfigured(providerId: string): AppError {
    return Errors.externalCredentialRequired(
      `Provider '${providerId}' is not configured on this deployment`,
      { providerId, reason: "provider_not_configured" },
    );
  },

  /** The requested analysis is not supported for this website/capability (§6). */
  capabilityNotSupported(message: string, details?: Record<string, unknown>): AppError {
    return Errors.capabilityNotSupported(message, details ? { details } : undefined);
  },
} as const;
