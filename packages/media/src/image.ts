import { createHash } from "node:crypto";
import sharp from "sharp";
import { AppError, Errors } from "@super-mcp/core";
import type { ImageFormat } from "./types.js";

export const MAX_IMAGE_BYTES = 8_000_000;
export const MAX_PIXELS = 16_777_216;
export const MAX_EDGE = 8_192;

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

export interface ImageInfo {
  readonly mimeType: "image/png" | "image/jpeg" | "image/webp";
  readonly format: ImageFormat;
  readonly width: number;
  readonly height: number;
}

export function sha256(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function promptHash(prompt: string): string {
  return createHash("sha256").update(prompt, "utf8").digest("hex");
}

/** Read a safe image header. Rejects SVG, unknown bytes, and decompression-bomb dimensions. */
export function inspectImage(bytes: Buffer, claimedMime?: string): ImageInfo {
  if (bytes.length === 0 || bytes.length > MAX_IMAGE_BYTES) {
    throw Errors.mediaArtifactInvalid("Image exceeds the size limit");
  }
  if (bytes.subarray(0, 4).toString("utf8").includes("<svg") || bytes.subarray(0, 5).toString("utf8").includes("<?xml")) {
    throw Errors.mediaArtifactInvalid("SVG is not an accepted image format");
  }
  const info = readHeader(bytes);
  if (claimedMime && claimedMime !== info.mimeType) {
    throw Errors.mediaArtifactInvalid("Image bytes do not match the declared type");
  }
  assertPixels(info.width, info.height);
  return info;
}

export async function assertDecodable(bytes: Buffer, info: ImageInfo): Promise<void> {
  try {
    const meta = await sharp(bytes, { limitInputPixels: MAX_PIXELS, sequentialRead: true }).metadata();
    if (!meta.width || !meta.height || meta.width !== info.width || meta.height !== info.height) {
      throw Errors.mediaArtifactInvalid("Image structure is invalid");
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw Errors.mediaArtifactInvalid("Image structure is invalid");
  }
}

export async function solidPng(width: number, height: number): Promise<Buffer> {
  assertPixels(width, height);
  return sharp({
    create: { width, height, channels: 3, background: { r: 12, g: 24, b: 36 } },
  }).png().toBuffer();
}

export async function transformImage(
  bytes: Buffer,
  operation: { readonly kind: "resize" | "crop" | "format" | "quality"; readonly width?: number; readonly height?: number; readonly left?: number; readonly top?: number; readonly format?: ImageFormat; readonly quality?: number },
): Promise<{ readonly bytes: Buffer; readonly info: ImageInfo }> {
  const info = inspectImage(bytes);
  await assertDecodable(bytes, info);
  let pipeline = sharp(bytes, { limitInputPixels: MAX_PIXELS, sequentialRead: true }).rotate();
  if (operation.kind === "resize") {
    const width = requireEdge(operation.width);
    const height = requireEdge(operation.height);
    if (width > 2048 || height > 2048) throw Errors.mediaTransformLimitExceeded("Requested image size is too large");
    pipeline = pipeline.resize(width, height, { fit: "fill" });
  } else if (operation.kind === "crop") {
    const width = requireEdge(operation.width);
    const height = requireEdge(operation.height);
    const left = operation.left ?? 0;
    const top = operation.top ?? 0;
    if (left < 0 || top < 0 || left + width > info.width || top + height > info.height) {
      throw Errors.validation("Crop rectangle is outside the image");
    }
    pipeline = pipeline.extract({ left, top, width, height });
  } else if (operation.kind === "format") {
    if (!operation.format) throw Errors.validation("A target format is required");
  } else if (operation.quality === undefined || operation.quality < 1 || operation.quality > 100) {
    throw Errors.validation("Quality must be between 1 and 100");
  }
  const format = operation.format ?? (operation.kind === "quality" ? "jpeg" : info.format);
  if (format === "jpeg") pipeline = pipeline.jpeg({ quality: operation.quality ?? 80, mozjpeg: true });
  else if (format === "webp") pipeline = pipeline.webp({ quality: operation.quality ?? 80 });
  else pipeline = pipeline.png();
  const output = await pipeline.toBuffer();
  const decoded = inspectImage(output);
  await assertDecodable(output, decoded);
  return { bytes: output, info: decoded };
}

export function readHeader(bytes: Buffer): ImageInfo {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(PNG)) {
    if (bytes.toString("ascii", 12, 16) !== "IHDR") throw Errors.mediaArtifactInvalid("Image structure is invalid");
    return checked("png", "image/png", bytes.readUInt32BE(16), bytes.readUInt32BE(20));
  }
  if (bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    const size = jpegSize(bytes);
    return checked("jpeg", "image/jpeg", size.width, size.height);
  }
  if (bytes.length >= 16 && bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") {
    const size = webpSize(bytes);
    return checked("webp", "image/webp", size.width, size.height);
  }
  throw Errors.mediaArtifactInvalid("Image format is not supported");
}

function checked(format: ImageFormat, mimeType: ImageInfo["mimeType"], width: number, height: number): ImageInfo {
  assertPixels(width, height);
  return { format, mimeType, width, height };
}

function assertPixels(width: number, height: number): void {
  if (!Number.isSafeInteger(width) || !Number.isSafeInteger(height) || width < 1 || height < 1 || width > MAX_EDGE || height > MAX_EDGE) {
    throw Errors.mediaArtifactInvalid("Image dimensions are not allowed");
  }
  if (width * height > MAX_PIXELS) throw Errors.mediaArtifactInvalid("Image dimensions are not allowed");
}

function requireEdge(value: number | undefined): number {
  if (!value || !Number.isSafeInteger(value) || value < 1) throw Errors.validation("Image dimension is invalid");
  return value;
}

function jpegSize(bytes: Buffer): { width: number; height: number } {
  let offset = 2;
  while (offset + 8 < bytes.length) {
    if (bytes[offset] !== 0xff) break;
    const marker = bytes[offset + 1]!;
    if (marker === 0xc0 || marker === 0xc1 || marker === 0xc2) {
      return { height: bytes.readUInt16BE(offset + 5), width: bytes.readUInt16BE(offset + 7) };
    }
    const length = bytes.readUInt16BE(offset + 2);
    if (length < 2) break;
    offset += 2 + length;
  }
  throw Errors.mediaArtifactInvalid("Image structure is invalid");
}

function webpSize(bytes: Buffer): { width: number; height: number } {
  const chunk = bytes.toString("ascii", 12, 16);
  if (chunk === "VP8X" && bytes.length >= 30) {
    const width = 1 + bytes.readUIntLE(24, 3);
    const height = 1 + bytes.readUIntLE(27, 3);
    return { width, height };
  }
  if (chunk === "VP8 " && bytes.length >= 30) {
    return { width: bytes.readUInt16LE(26) & 0x3fff, height: bytes.readUInt16LE(28) & 0x3fff };
  }
  if (chunk === "VP8L" && bytes.length >= 25) {
    const bits = bytes.readUInt32LE(21);
    return { width: (bits & 0x3fff) + 1, height: ((bits >> 14) & 0x3fff) + 1 };
  }
  throw Errors.mediaArtifactInvalid("Image structure is invalid");
}
