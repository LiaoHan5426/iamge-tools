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
import { normalizePaperBackground } from "./background.js";
import { removeStainsAndSpecks } from "./stain.js";
import type { CleanOptions, CleanResult } from "./types.js";

export type { CleanMetadata, CleanOptions, CleanResult } from "./types.js";
export { normalizePaperBackground } from "./background.js";
export { removeStainsAndSpecks } from "./stain.js";

export interface CleanSurfaceOutput {
  backend: "opencv" | "js";
  backgroundNormalized: boolean;
  stainsCleaned: number;
  elapsedMs: number;
}

/**
 * In-place background normalization and stain cleanup on an existing CanvasSurface.
 */
export function applyCleanToSurface(
  surface: CanvasSurface,
  options: CleanOptions = {},
  cv?: OpenCv | null,
): CleanSurfaceOutput {
  const started = nowMs();
  const doBackground = options.normalizeBackground ?? true;
  const backgroundStrength = options.backgroundStrength ?? 0.7;
  const doStains = options.removeStains ?? true;
  const stainSensitivity = options.stainSensitivity ?? 0.5;
  const maxStainSize = options.maxStainSize ?? 18;
  const denoise = options.denoise ?? 0.25;

  let backend: "opencv" | "js" = cv ? "opencv" : "js";
  const backgroundNormalized = doBackground && backgroundStrength > 0.001;
  if (backgroundNormalized) {
    backend = normalizePaperBackground(surface, { strength: backgroundStrength }, cv);
  }

  let stainsCleaned = 0;
  if (doStains) {
    const stainResult = removeStainsAndSpecks(
      surface,
      { sensitivity: stainSensitivity, maxStainSize, denoise },
      cv,
    );
    stainsCleaned = stainResult.stainsCleaned;
    if (stainResult.backend === "js") backend = "js";
  }

  return {
    backend,
    backgroundNormalized,
    stainsCleaned,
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
