import { decodeImageBitmapRaw } from "../../core/decode.js";
import { nowMs } from "../../core/types.js";
import { shouldCorrectSkew } from "../geometry/math.js";
import { analyzeSkewLowMemory } from "../geometry/skew.js";
import { processDocumentSurface } from "../processor.js";
import type {
  ImageCorrectionMetadata,
  ImageCorrectionResult,
  OrientationPrediction,
  WorkerPayload,
} from "../types.js";
import type { DiagnosticReport } from "../diagnostics.js";
import {
  bindWorkerHandler,
  createPreviewImageData,
  isOrientationAccepted,
  MAX_IMAGE_PIXELS,
  transformBitmapToBlob,
  type CorrectionWorkerScope,
} from "./shared.js";

const worker = self as unknown as CorrectionWorkerScope;

function unavailablePrediction(): OrientationPrediction {
  return { orientation: 0, confidence: 0, margin: 0, consistency: 0 };
}

async function correctImage(
  payload: WorkerPayload,
  report: DiagnosticReport,
): Promise<ImageCorrectionResult> {
  const started = nowMs();
  if (payload.action === "warmup") {
    return {
      corrected: false,
      blob: null,
      metadata: { processingMode: "low-memory", timings: { totalMs: 0 } },
    };
  }
  if (!payload.arrayBuffer) throw new Error("缺少图片数据");

  const decodeStart = nowMs();
  report("开始解码图片", { inputBytes: payload.arrayBuffer.byteLength });
  const bitmap = await decodeImageBitmapRaw(
    new Blob([payload.arrayBuffer], { type: payload.mimeType || "image/jpeg" }),
  );
  const decodeMs = Math.round(nowMs() - decodeStart);

  try {
    const resized = bitmap.width * bitmap.height > MAX_IMAGE_PIXELS;
    if (Math.max(bitmap.width, bitmap.height) / Math.min(bitmap.width, bitmap.height) > 20) {
      throw new Error("图片长宽比超过 20:1");
    }

    const skewStart = nowMs();
    const preview = createPreviewImageData(bitmap);
    const analysis = analyzeSkewLowMemory(preview);
    const skewMs = Math.round(nowMs() - skewStart);

    const prediction = payload.orientationPrediction || unavailablePrediction();
    const orientationAvailable = Boolean(payload.orientationPrediction);
    const orientationAccepted = orientationAvailable && isOrientationAccepted(prediction);
    const orientationApplied = orientationAccepted && prediction.orientation !== 0;
    const deskewApplied = shouldCorrectSkew(analysis);
    const corrected = orientationApplied || deskewApplied;
    report("纠偏决策", {
      analysis,
      prediction: payload.orientationPrediction || null,
      orientationAccepted,
      orientationApplied,
      deskewApplied,
      resized,
    });

    const metadata: ImageCorrectionMetadata = {
      orientation: prediction.orientation,
      orientationConfidence: prediction.confidence,
      orientationMargin: prediction.margin,
      orientationConsistency: prediction.consistency,
      orientationAvailable,
      orientationApplied,
      deskewAngle: analysis.angle,
      deskewConfidence: analysis.confidence,
      deskewApplied,
      lowMemoryMode: true,
      resized,
      originalWidth: bitmap.width,
      originalHeight: bitmap.height,
    };

    let geometryFallbackReason: string | undefined;
    try {
      const result = await processDocumentSurface(bitmap, {
        mimeType: payload.mimeType,
        crop: payload.crop,
        deskew: payload.deskew,
        tools: payload.tools,
        enhance: payload.enhance,
        clean: payload.clean,
        diagnostics: payload.diagnostics
          ? {
              report,
              verbose: payload.diagnostics === "verbose",
              snapshotSize: payload.diagnosticSnapshots || 0,
            }
          : undefined,
        rotation: orientationApplied ? prediction.orientation : 0,
        fallbackDeskew: deskewApplied ? analysis.angle : 0,
      });
      result.metadata = {
        ...metadata,
        ...result.metadata,
        deskewApplied: Boolean(result.metadata.perspectiveApplied || result.metadata.legacyDeskew),
        processingMode: "low-memory",
        timings: {
          decodeMs,
          skewMs,
          ...result.metadata.timings,
          totalMs: Math.round(nowMs() - started),
        },
      };
      return result;
    } catch (error) {
      geometryFallbackReason = error instanceof Error ? error.message : String(error);
      report("核心几何处理失败，回退基础旋转纠偏", { reason: geometryFallbackReason });
      if (
        payload.tools ||
        payload.deskew === false ||
        payload.crop === false ||
        payload.orientation === false ||
        payload.enhance ||
        payload.clean
      ) {
        throw error;
      }
    }

    metadata.geometryFallbackReason = geometryFallbackReason;
    if (!corrected && !resized) {
      metadata.timings = { decodeMs, skewMs, totalMs: Math.round(nowMs() - started) };
      return { corrected: false, blob: null, metadata };
    }
    const encodeStart = nowMs();
    const blob = await transformBitmapToBlob(
      bitmap,
      payload.mimeType || "image/jpeg",
      orientationApplied ? prediction.orientation : 0,
      deskewApplied ? analysis.angle : 0,
    );
    metadata.timings = {
      decodeMs,
      skewMs,
      encodeMs: Math.round(nowMs() - encodeStart),
      totalMs: Math.round(nowMs() - started),
    };
    return { corrected: corrected || resized, blob, metadata };
  } finally {
    bitmap.close();
  }
}

bindWorkerHandler(worker, correctImage);
