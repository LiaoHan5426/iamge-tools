import { getCompatCapability } from "../core/capability.js";
import { decodeHtmlImage } from "../core/decode.js";
import { nowMs } from "../core/types.js";
import { directionAccepted } from "./orientation/refine.js";
import { processDocumentSurface } from "./processor.js";
import type {
  ImageCorrectionCapability,
  ImageCorrectionOptions,
  ImageCorrectionResult,
  OrientationPrediction,
} from "./types.js";

export function compatImageCorrectionCapability(): ImageCorrectionCapability {
  return getCompatCapability(typeof window !== "undefined" ? window : globalThis);
}

/**
 * Main-thread Canvas compatibility entry for IE11 and browsers without Worker / OffscreenCanvas.
 * Never imports WASM, OpenCV, or ONNX Runtime statically.
 */
export async function correctImageFileCompat(
  file: Blob,
  options: ImageCorrectionOptions = {},
): Promise<ImageCorrectionResult> {
  if (!file || !file.size) throw new Error("请选择非空图片文件");
  const started = nowMs();
  const decodeStart = nowMs();
  const image = await decodeHtmlImage(file);
  const decodeMs = Math.round(nowMs() - decodeStart);

  let prediction: OrientationPrediction | null = null;
  let orientationMs = 0;
  if (typeof options.predictOrientation === "function" && options.orientation !== false) {
    const oriStart = nowMs();
    try {
      prediction = await options.predictOrientation(image);
    } catch {
      prediction = null;
    }
    orientationMs = Math.round(nowMs() - oriStart);
  }

  const accepted = directionAccepted(prediction);
  const tools = options.tools || {};
  const requested = Number(tools.limit) || 0;
  const limits = [requested];
  for (const cap of [1080, 720, 480]) {
    if (!requested || cap < requested) limits.push(cap);
  }

  let lastError: unknown;
  for (let index = 0; index < limits.length; index += 1) {
    try {
      const result = await processDocumentSurface(image, {
        mimeType: file.type,
        crop: options.crop,
        deskew: options.deskew,
        enhance: options.enhance,
        clean: options.clean,
        tools: {
          limit: limits[index],
          padding: tools.padding,
          turn: tools.turn,
          fine: tools.fine,
          corners: tools.corners,
          keepCropSource: tools.keepCropSource,
        },
        rotation: accepted && prediction ? prediction.orientation : 0,
      });
      result.metadata = {
        ...result.metadata,
        processingMode: "compatibility",
        lowMemoryMode: true,
        orientation: prediction ? prediction.orientation : 0,
        orientationConfidence: prediction ? prediction.confidence : 0,
        orientationMargin: prediction ? prediction.margin : 0,
        orientationConsistency: prediction ? prediction.consistency : 0,
        orientationAvailable: Boolean(prediction),
        orientationApplied: Boolean(accepted && prediction && prediction.orientation),
        deskewApplied: Boolean(result.metadata.perspectiveApplied),
        degraded: index > 0,
        ...(options.fallbackReason ? { fallbackReason: options.fallbackReason } : {}),
        timings: {
          decodeMs,
          ...(orientationMs > 0 ? { orientationMs } : {}),
          ...result.metadata.timings,
          totalMs: Math.round(nowMs() - started),
        },
      };
      return result;
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError || "图片处理失败"));
}
