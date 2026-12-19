import type { CV as OpenCv } from "@techstark/opencv-js";
import { decodeHtmlImage } from "../core/decode.js";
import {
  canvasToBlob,
  createSurface,
  getContext2d,
  getImageDimensions,
  releaseSurface,
} from "../core/surface.js";
import { nowMs, type CanvasSurface } from "../core/types.js";
import { applyContrast } from "./contrast.js";
import { applySharpen } from "./sharpen.js";
import type { EnhanceOptions, EnhanceResult } from "./types.js";

export type { EnhanceMetadata, EnhanceOptions, EnhanceResult } from "./types.js";
export { applyContrast } from "./contrast.js";
export { applySharpen } from "./sharpen.js";

export interface EnhanceSurfaceOutput {
  backend: "opencv" | "js";
  sharpenApplied: boolean;
  contrastApplied: boolean;
  elapsedMs: number;
}

/**
 * In-place clarity enhancement on an existing CanvasSurface (zero re-encoding in pipelines).
 */
export function applyEnhanceToSurface(
  surface: CanvasSurface,
  options: EnhanceOptions = {},
  cv?: OpenCv | null,
): EnhanceSurfaceOutput {
  const started = nowMs();
  const sharpenAmount = options.sharpen ?? 0.65;
  const radius = options.radius ?? 1.5;
  const threshold = options.threshold ?? 4;
  const contrastStrength = options.contrast ?? 0.35;
  const clahe = options.clahe ?? true;

  let backend: "opencv" | "js" = cv ? "opencv" : "js";
  const contrastApplied = contrastStrength > 0.001;
  if (contrastApplied) {
    backend = applyContrast(surface, { strength: contrastStrength, clahe }, cv);
  }
  const sharpenApplied = sharpenAmount > 0.001;
  if (sharpenApplied) {
    const sharpenBackend = applySharpen(surface, { amount: sharpenAmount, radius, threshold }, cv);
    if (sharpenBackend === "js") backend = "js";
  }

  return {
    backend,
    sharpenApplied,
    contrastApplied,
    elapsedMs: Math.round(nowMs() - started),
  };
}

/**
 * Standalone clarity enhancement helper (works on all browsers including IE11 via Canvas fallback).
 */
export async function enhanceImageFile(
  file: Blob,
  options: EnhanceOptions = {},
  cv?: OpenCv | null,
): Promise<EnhanceResult> {
  if (!file || !file.size) throw new Error("请选择非空图片文件");
  const started = nowMs();
  const decodeStart = nowMs();
  const image = await decodeHtmlImage(file);
  const decodeMs = Math.round(nowMs() - decodeStart);
  const { width, height } = getImageDimensions(image);
  const surface = createSurface(width, height);
  try {
    const ctx = getContext2d(surface, true);
    ctx.drawImage(image, 0, 0, width, height);
    const out = applyEnhanceToSurface(surface, options, cv);
    const encodeStart = nowMs();
    const mimeType = file.type === "image/png" ? "image/png" : "image/jpeg";
    const blob = await canvasToBlob(surface, mimeType, 0.92);
    const encodeMs = Math.round(nowMs() - encodeStart);
    return {
      blob,
      metadata: {
        width,
        height,
        backend: out.backend,
        sharpenApplied: out.sharpenApplied,
        contrastApplied: out.contrastApplied,
        timings: {
          decodeMs,
          enhanceMs: out.elapsedMs,
          encodeMs,
          totalMs: Math.round(nowMs() - started),
        },
      },
    };
  } finally {
    releaseSurface(surface);
  }
}
