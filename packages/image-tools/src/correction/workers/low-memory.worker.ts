import { decodeImageBitmapRaw } from "../../core/decode.js";
import { nowMs } from "../../core/types.js";
import { largestInnerRectangle, shouldCorrectSkew } from "../geometry/math.js";
import { analyzeSkewLowMemory } from "../geometry/skew.js";
import { processDocumentSurface } from "../processor.js";
import type {
  ImageCorrectionMetadata,
  ImageCorrectionResult,
  OrientationPrediction,
  WorkerPayload,
  WorkerRequest,
  WorkerResponse,
} from "../types.js";
import type { DiagnosticReport } from "../diagnostics.js";

interface LowMemoryWorkerScope {
  onmessage: (event: MessageEvent<WorkerRequest>) => void;
  postMessage(message: WorkerResponse): void;
}

const worker = self as unknown as LowMemoryWorkerScope;

const ANALYSIS_PREVIEW_MAX = 768;
const MAX_IMAGE_PIXELS = 16000000;
const ORIENTATION_CONFIDENCE_THRESHOLD = 0.6;
const ORIENTATION_MARGIN_THRESHOLD = 0.3;
const ORIENTATION_CONSISTENCY_THRESHOLD = 0.75;

function createPreview(bitmap: ImageBitmap): ImageData {
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = longest > ANALYSIS_PREVIEW_MAX ? ANALYSIS_PREVIEW_MAX / longest : 1;
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("OffscreenCanvas 2D 不可用");
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  return context.getImageData(0, 0, width, height);
}

function unavailablePrediction(): OrientationPrediction {
  return { orientation: 0, confidence: 0, margin: 0, consistency: 0 };
}

async function transformBitmapToBlob(
  bitmap: ImageBitmap,
  mimeType: string,
  orientation: number,
  deskewAngle: number,
): Promise<Blob> {
  const swapSides = orientation === 90 || orientation === 270;
  const orientedWidth = swapSides ? bitmap.height : bitmap.width;
  const orientedHeight = swapSides ? bitmap.width : bitmap.height;
  const radians = (deskewAngle * Math.PI) / 180;
  const { width, height } = largestInnerRectangle(orientedWidth, orientedHeight, deskewAngle);
  const outputScale = Math.min(1, Math.sqrt(MAX_IMAGE_PIXELS / (width * height)));
  const outputWidth = Math.max(1, Math.floor(width * outputScale));
  const outputHeight = Math.max(1, Math.floor(height * outputScale));
  const canvas = new OffscreenCanvas(outputWidth, outputHeight);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("OffscreenCanvas 2D 不可用");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, outputWidth, outputHeight);
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.scale(outputScale, outputScale);
  context.translate(width / 2, height / 2);
  context.rotate(-radians);
  if (orientation === 90) context.rotate(-Math.PI / 2);
  else if (orientation === 180) context.rotate(Math.PI);
  else if (orientation === 270) context.rotate(Math.PI / 2);
  context.drawImage(bitmap, -bitmap.width / 2, -bitmap.height / 2);
  context.save();
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.globalCompositeOperation = "destination-over";
  context.fillStyle = "#fff";
  context.fillRect(0, 0, outputWidth, outputHeight);
  context.restore();
  const outputType = mimeType === "image/png" ? "image/png" : "image/jpeg";
  return canvas.convertToBlob({ type: outputType, quality: 0.92 });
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
    const preview = createPreview(bitmap);
    const analysis = analyzeSkewLowMemory(preview);
    const skewMs = Math.round(nowMs() - skewStart);

    const prediction = payload.orientationPrediction || unavailablePrediction();
    const orientationAvailable = Boolean(payload.orientationPrediction);
    const orientationAccepted =
      orientationAvailable &&
      prediction.confidence >= ORIENTATION_CONFIDENCE_THRESHOLD &&
      prediction.margin >= ORIENTATION_MARGIN_THRESHOLD &&
      prediction.consistency >= ORIENTATION_CONSISTENCY_THRESHOLD;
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

worker.onmessage = async ({ data }) => {
  try {
    const report: DiagnosticReport = data.payload.diagnostics
      ? (stage, details, snapshot) => {
          worker.postMessage({
            requestId: data.requestId,
            diagnostic: true,
            stage,
            details,
            snapshot,
          });
        }
      : () => undefined;
    const result = await correctImage(data.payload, report);
    worker.postMessage({ requestId: data.requestId, ok: true, result });
  } catch (error) {
    const err = error as Error;
    worker.postMessage({
      requestId: data.requestId,
      ok: false,
      error: err && err.message ? err.message : String(error),
      fatal: false,
    });
  }
};
