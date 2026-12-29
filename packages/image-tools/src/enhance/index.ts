import type { CV as OpenCv } from "@techstark/opencv-js";
import { decodeHtmlImage } from "../core/decode.js";
import {
  canvasToBlob,
  createSurface,
  getContext2d,
  getImageDimensions,
  releaseSurface,
} from "../core/surface.js";
import { measureDocumentImage } from "../core/image-stats.js";
import { nowMs, type CanvasSurface } from "../core/types.js";
import { resolveEnhanceParams } from "./auto.js";
import { applyContrast } from "./contrast.js";
import { applySharpen } from "./sharpen.js";
import type { EnhanceOptions, EnhanceResult, ResolvedEnhanceParams } from "./types.js";

export type {
  EnhanceMetadata,
  EnhanceOptions,
  EnhanceParams,
  EnhanceResult,
  ResolvedEnhanceParams,
} from "./types.js";
export { ENHANCE_DEFAULTS, estimateEnhanceParams, resolveEnhanceParams } from "./auto.js";
export { applyContrast } from "./contrast.js";
export { applySharpen } from "./sharpen.js";

export interface EnhanceSurfaceOutput {
  backend: "opencv" | "js";
  sharpenApplied: boolean;
  contrastApplied: boolean;
  params: ResolvedEnhanceParams;
  elapsedMs: number;
}

/**
 * In-place clarity enhancement on an existing CanvasSurface (zero re-encoding in pipelines).
 * Parameters the caller omits are estimated from this surface, so run it after cleaning.
 */
export function applyEnhanceToSurface(
  surface: CanvasSurface,
  options: EnhanceOptions = {},
  cv?: OpenCv | null,
): EnhanceSurfaceOutput {
  const started = nowMs();
  const resolved = resolveEnhanceParams(options, () => measureDocumentImage(surface));
  const p = resolved.params;

  let backend: "opencv" | "js" = cv ? "opencv" : "js";
  const contrastApplied = p.contrast > 0.001;
  if (contrastApplied) {
    backend = applyContrast(surface, { strength: p.contrast, clahe: p.clahe }, cv);
  }
  const sharpenApplied = p.sharpen > 0.001;
  if (sharpenApplied) {
    const sharpenBackend = applySharpen(
      surface,
      { amount: p.sharpen, radius: p.radius, threshold: p.threshold },
      cv,
    );
    if (sharpenBackend === "js") backend = "js";
  }

  return {
    backend,
    sharpenApplied,
    contrastApplied,
    params: resolved,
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
        params: out.params,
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
