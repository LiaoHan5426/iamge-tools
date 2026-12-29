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
import { resolveCleanParams } from "./auto.js";
import { normalizePaperBackground } from "./background.js";
import { removeStainsAndSpecks } from "./stain.js";
import type { CleanOptions, CleanResult, ResolvedCleanParams } from "./types.js";

export type {
  CleanMetadata,
  CleanOptions,
  CleanParams,
  CleanResult,
  ResolvedCleanParams,
} from "./types.js";
export { CLEAN_DEFAULTS, estimateCleanParams, resolveCleanParams } from "./auto.js";
export { normalizePaperBackground } from "./background.js";
export { removeStainsAndSpecks } from "./stain.js";

export interface CleanSurfaceOutput {
  backend: "opencv" | "js";
  backgroundNormalized: boolean;
  stainsCleaned: number;
  params: ResolvedCleanParams;
  elapsedMs: number;
}

/**
 * In-place background normalization and stain cleanup on an existing CanvasSurface.
 * Parameters the caller omits are estimated from this surface.
 */
export function applyCleanToSurface(
  surface: CanvasSurface,
  options: CleanOptions = {},
  cv?: OpenCv | null,
): CleanSurfaceOutput {
  const started = nowMs();
  const resolved = resolveCleanParams(options, () => measureDocumentImage(surface));
  const p = resolved.params;

  let backend: "opencv" | "js" = cv ? "opencv" : "js";
  const backgroundNormalized = p.normalizeBackground && p.backgroundStrength > 0.001;
  if (backgroundNormalized) {
    backend = normalizePaperBackground(surface, { strength: p.backgroundStrength }, cv);
  }

  let stainsCleaned = 0;
  if (p.removeStains) {
    const stainResult = removeStainsAndSpecks(
      surface,
      { sensitivity: p.stainSensitivity, maxStainSize: p.maxStainSize, denoise: p.denoise },
      cv,
    );
    stainsCleaned = stainResult.stainsCleaned;
    if (stainResult.backend === "js") backend = "js";
  }

  return {
    backend,
    backgroundNormalized,
    stainsCleaned,
    params: resolved,
    elapsedMs: Math.round(nowMs() - started),
  };
}

/**
 * Standalone stain & background cleanup helper (works on all browsers including IE11).
 */
export async function cleanImageFile(
  file: Blob,
  options: CleanOptions = {},
  cv?: OpenCv | null,
): Promise<CleanResult> {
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
    const out = applyCleanToSurface(surface, options, cv);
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
        backgroundNormalized: out.backgroundNormalized,
        stainsCleaned: out.stainsCleaned,
        params: out.params,
        timings: {
          decodeMs,
          cleanMs: out.elapsedMs,
          encodeMs,
          totalMs: Math.round(nowMs() - started),
        },
      },
    };
  } finally {
    releaseSurface(surface);
  }
}
