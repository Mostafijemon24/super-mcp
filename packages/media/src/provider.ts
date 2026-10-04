import { Errors } from "@super-mcp/core";
import type { GenerateRequest, MediaModelSpec, MediaProvider } from "./types.js";

export function findModel(provider: MediaProvider, modelId: string): MediaModelSpec {
  const model = provider.models.find((item) => item.id === modelId);
  if (!model) throw Errors.capabilityNotSupported(`Image model '${modelId}' is not registered`);
  return model;
}

export function assertRequestSupported(model: MediaModelSpec, request: GenerateRequest): void {
  if (!model.operations.includes("generate")) throw Errors.capabilityNotSupported("Image generation is not supported");
  if (!model.sizes.includes(request.size)) throw Errors.capabilityNotSupported(`Image size '${request.size}' is not supported`);
  if (!model.formats.includes(request.format)) throw Errors.capabilityNotSupported(`Image format '${request.format}' is not supported`);
  if (!model.qualities.includes(request.quality)) throw Errors.capabilityNotSupported(`Image quality '${request.quality}' is not supported`);
  if (!model.backgrounds.includes(request.background)) throw Errors.capabilityNotSupported(`Image background '${request.background}' is not supported`);
  if (request.outputCount > model.maxOutputs) throw Errors.validation("Image output count is too high");
}

export function priceOf(model: MediaModelSpec, request: GenerateRequest): number {
  const row = model.priceMinor[request.size];
  const unit = row?.[request.quality];
  if (!Number.isSafeInteger(unit) || unit === undefined || unit < 0) {
    throw Errors.mediaCostLimitExceeded("Image cost cannot be determined", { reason: "unknown_cost" });
  }
  const total = unit * request.outputCount;
  if (!Number.isSafeInteger(total) || total < 0) {
    throw Errors.mediaCostLimitExceeded("Image cost cannot be determined", { reason: "unknown_cost" });
  }
  return total;
}

export function longEdge(size: string): number {
  const match = /^(\d+)x(\d+)$/u.exec(size);
  if (!match) throw Errors.capabilityNotSupported("Image size is not supported");
  return Math.max(Number(match[1]), Number(match[2]));
}
