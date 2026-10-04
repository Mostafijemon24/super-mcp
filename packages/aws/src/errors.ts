import { AppError, Errors } from "@super-mcp/core";

interface SdkLike {
  readonly name?: string;
  readonly $metadata?: { readonly httpStatusCode?: number; readonly requestId?: string };
}

/** Map AWS SDK failures to Super MCP errors. Raw AWS messages are not returned. */
export function mapAwsSdkError(err: unknown): AppError {
  if (err instanceof AppError) return err;
  const e = (err ?? {}) as SdkLike;
  const status = e.$metadata?.httpStatusCode ?? 0;
  const name = e.name ?? "";
  const details = {
    ...(e.$metadata?.requestId ? { requestId: e.$metadata.requestId } : {}),
    ...(status ? { status } : {}),
  };
  if (status === 401 || name === "ExpiredTokenException" || name === "UnrecognizedClientException") {
    return Errors.connectionRevoked("AWS rejected the temporary credentials", details);
  }
  if (
    status === 403 ||
    name === "AccessDenied" ||
    name === "AccessDeniedException" ||
    name === "UnauthorizedOperation" ||
    name === "NotAuthorized"
  ) {
    return Errors.scopeRequired([], "AWS denied this operation");
  }
  if (
    status === 404 ||
    name === "NotFoundException" ||
    name === "NoSuchBucket" ||
    name === "NoSuchEntity" ||
    name === "ServiceNotFoundException" ||
    name === "ClusterNotFoundException" ||
    name === "TaskDefinitionNotFoundException" ||
    name === "ImageNotFoundException"
  ) {
    return Errors.notFound("AWS resource not found");
  }
  if (status === 429 || name === "TooManyRequestsException" || name === "RequestLimitExceeded" || /Throttl/u.test(name)) {
    return Errors.rateLimited("AWS throttled the request", { details });
  }
  if (status >= 500) return Errors.providerUnavailable("AWS is unavailable", { details });
  return Errors.remoteError("AWS request failed", details);
}
