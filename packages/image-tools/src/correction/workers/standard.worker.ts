import cvModule from "@techstark/opencv-js";
import * as ort from "onnxruntime-web/wasm";
import { decodeImageBitmapRaw } from "../../core/decode.js";
import { initializeOpenCvModule } from "../../core/opencv.js";
import { assetUrl, configureOrtWasmPaths, ORT_LOG_SEVERITY_ERROR } from "../../core/ort.js";
import { nowMs } from "../../core/types.js";
import type { DiagnosticReport } from "../diagnostics.js";
import { largestInnerRectangle, shouldCorrectSkew } from "../geometry/math.js";
import { createEnhancedAnalysisPreview, inspectPreviewQuality } from "../geometry/preprocess.js";
import { DEFAULT_SEGMENTATION_MODEL, segmentDocumentQuadOnnx } from "../geometry/segment-onnx.js";
import { analyzeSkewLowMemory, analyzeSkewOpenCv, rotateBoundOpenCv } from "../geometry/skew.js";
import { predictOrientationWasm } from "../orientation/predict.js";
import { directionAccepted, resolveDirection } from "../orientation/refine.js";
import { processDocumentSurface } from "../processor.js";

import type { CV as OpenCv, Mat } from "@techstark/opencv-js";
import type { DetectedPaperQuad } from "../geometry/contour.js";
import type {
  DocumentSegmentationOptions,
  ImageCorrectionResult,
  OrientationPrediction,
  WorkerPayload,
  WorkerRequest,
  WorkerResponse,
} from "../types.js";

interface StandardWorkerScope {
  onmessage: (event: MessageEvent<WorkerRequest>) => void;
  postMessage(message: WorkerResponse): void;
}

const worker = self as unknown as StandardWorkerScope;

const ANALYSIS_PREVIEW_MAX = 768;
const MAX_IMAGE_PIXELS = 16000000;
const ORIENTATION_CONFIDENCE_THRESHOLD = 0.6;
const ORIENTATION_MARGIN_THRESHOLD = 0.3;
const ORIENTATION_CONSISTENCY_THRESHOLD = 0.75;

let cvPromise: Promise<OpenCv> | null = null;
let sessionPromise: Promise<ort.InferenceSession> | null = null;
const segmentationSessions = new Map<string, Promise<ort.InferenceSession>>();

function resolveSegmentationOptions(
  segmentation: WorkerPayload["segmentation"],
): (DocumentSegmentationOptions & { modelUrl: string }) | null {
  if (!segmentation) return null;
  if (segmentation === true) {
    return { modelUrl: assetUrl(import.meta.url, DEFAULT_SEGMENTATION_MODEL) };
  }
  return {
    ...segmentation,
    modelUrl: segmentation.modelUrl || assetUrl(import.meta.url, DEFAULT_SEGMENTATION_MODEL),
  };
}

function segmentationSession(
  options: DocumentSegmentationOptions & { modelUrl: string },
): Promise<ort.InferenceSession> {
  const existing = segmentationSessions.get(options.modelUrl);
  if (existing) return existing;
  const created = (async () => {
    configureOrtWasmPaths(ort, import.meta.url);
    return ort.InferenceSession.create(options.modelUrl, {
      executionProviders: ["wasm"],
      graphOptimizationLevel: "all",
      logSeverityLevel: ORT_LOG_SEVERITY_ERROR,
    });
  })();
  created.catch(() => segmentationSessions.delete(options.modelUrl));
  segmentationSessions.set(options.modelUrl, created);
  return created;
}

function markInitializationFailure<T>(promise: Promise<T>, stage: string): Promise<T> {
  return promise.catch((cause) => {
    const detail = cause && cause.message ? cause.message : String(cause);
    const error = new Error(`${stage} 初始化失败：${detail || "浏览器内存不足或 WASM 不兼容"}`);
    throw Object.assign(error, { imageCorrectionFatal: true });
  });
}

function openCv(): Promise<OpenCv> {
  if (cvPromise) return cvPromise;
  cvPromise = markInitializationFailure(
    initializeOpenCvModule(cvModule) as Promise<OpenCv>,
    "OpenCV",
  );
  return cvPromise;
}

function orientationSession(): Promise<ort.InferenceSession> {
  if (sessionPromise) return sessionPromise;
  sessionPromise = markInitializationFailure(
    (async () => {
      configureOrtWasmPaths(ort, import.meta.url);
      return ort.InferenceSession.create(assetUrl(import.meta.url, "models/inference.onnx"), {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
        logSeverityLevel: ORT_LOG_SEVERITY_ERROR,
      });
    })(),
    "方向模型",
  );
  return sessionPromise;
}

function createPreview(cv: OpenCv, bitmap: ImageBitmap): Mat {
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
  return cv.matFromImageData(context.getImageData(0, 0, width, height));
}

function createPreviewImageData(bitmap: ImageBitmap): ImageData {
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
  const lowMemoryMode = Boolean(payload.lowMemoryMode);
  const strategy = payload.orientationStrategy || "fast";

  // Parallel initialization of OpenCV 5.0 WASM and ORT 1.31.1 WASM eliminates serial cold-start wait!
  const initStart = nowMs();
  report("并行初始化 OpenCV 5.0 与 ONNX 方向模型", { lowMemoryMode });
  const [session, cv] = await Promise.all([
    lowMemoryMode || payload.orientation === false ? Promise.resolve(null) : orientationSession(),
    lowMemoryMode ? Promise.resolve(null) : openCv(),
  ]);
  const initMs = Math.round(nowMs() - initStart);

  if (payload.action === "warmup") {
    return {
      corrected: false,
      blob: null,
      metadata: {
        processingMode: "standard",
        orientationAvailable: Boolean(session),
        timings: { initMs, totalMs: Math.round(nowMs() - started) },
      },
    };
  }

  if (!payload.arrayBuffer) throw new Error("缺少图片数据");

  const decodeStart = nowMs();
  report("运行库就绪，开始解码图片", { orientationAvailable: Boolean(session), initMs });
  const bitmap = await decodeImageBitmapRaw(
    new Blob([payload.arrayBuffer], { type: payload.mimeType || "image/jpeg" }),
  );
  const decodeMs = Math.round(nowMs() - decodeStart);

  let preview: Mat | ImageData | null = null;
  let enhancedPreview: Mat | null = null;
  let orientationInput: Mat | ImageData | null = null;
  try {
    const resized = bitmap.width * bitmap.height > MAX_IMAGE_PIXELS;
    if (Math.max(bitmap.width, bitmap.height) / Math.min(bitmap.width, bitmap.height) > 20) {
      throw new Error("图片长宽比超过 20:1");
    }

    const skewStart = nowMs();
    preview = cv ? createPreview(cv, bitmap) : createPreviewImageData(bitmap);
    let analysis =
      cv && "cols" in preview
        ? analyzeSkewOpenCv(cv, preview)
        : analyzeSkewLowMemory(preview as ImageData);

    // Decoupled analysis preprocessing (never touches main bitmap):
    // When skew evidence is weak on low-contrast or unevenly shadowed images, retry on a
    // lighting-normalized + mild-CLAHE preview copy with adaptive Canny thresholds.
    let enhancedSkewRetry: "skipped" | "rejected" | "adopted" = "skipped";
    if (
      cv &&
      "cols" in preview &&
      (analysis.confidence < 0.8 ||
        analysis.lineCount < 10 ||
        analysis.reasonCode === "INSUFFICIENT_LINES" ||
        analysis.reasonCode === "LOW_CONFIDENCE")
    ) {
      const stats = inspectPreviewQuality(preview);
      if (stats.needsEnhancement) {
        enhancedPreview = createEnhancedAnalysisPreview(cv, preview);
        if (enhancedPreview) {
          const enhancedAnalysis = analyzeSkewOpenCv(cv, enhancedPreview, true);
          const enhancedBetter =
            enhancedAnalysis.lineCount >= 8 &&
            (enhancedAnalysis.confidence > analysis.confidence + 0.04 ||
              (analysis.lineCount < 8 && enhancedAnalysis.confidence >= 0.65));
          enhancedSkewRetry = enhancedBetter ? "adopted" : "rejected";
          if (enhancedBetter) analysis = enhancedAnalysis;
        }
      }
    }

    let largeAngleVerified = false;
    let verification: ReturnType<typeof analyzeSkewOpenCv> | null = null;
    orientationInput = preview;
    if (cv && "cols" in preview && analysis.angleSource === "large_angle_fallback") {
      const prealigned = rotateBoundOpenCv(cv, preview, analysis.angle);
      verification = analyzeSkewOpenCv(cv, prealigned);
      largeAngleVerified =
        verification.angleSource === "small_angle" &&
        verification.lineCount >= 8 &&
        verification.confidence >= 0.65 &&
        Math.abs(verification.angle) <= 0.75;
      if (largeAngleVerified) orientationInput = prealigned;
      else prealigned.delete();
    }
    const skewMs = Math.round(nowMs() - skewStart);

    const orientationStart = nowMs();
    let prediction: OrientationPrediction =
      session && payload.orientation !== false
        ? await predictOrientationWasm(ort, cv, session, orientationInput, strategy)
        : { orientation: 0, confidence: 0, margin: 0, consistency: 0 };
    if (session && payload.orientation !== false) {
      report("整页方向预测", {
        input: largeAngleVerified ? "大角度预对齐预览" : "预览图",
        prediction,
      });
    }

    // 1. Unless the full-page vote is saturated, let high-resolution text tiles decide.
    if (session && payload.orientation !== false && !largeAngleVerified) {
      prediction = await resolveDirection(
        bitmap,
        (surface) => {
          const canvas = surface as OffscreenCanvas;
          const ctx = canvas.getContext("2d", { willReadFrequently: true });
          if (!ctx) throw new Error("OffscreenCanvas 2D 不可用");
          return predictOrientationWasm(
            ort,
            null,
            session,
            ctx.getImageData(0, 0, canvas.width, canvas.height),
            strategy,
          );
        },
        prediction,
        report,
      ).catch((error) => {
        report("方向复核失败，沿用整页结果", {
          reason: error instanceof Error ? error.message : String(error),
        });
        return prediction;
      });
    }

    // 2. Only if BOTH full-page and high-res local refinement still fail acceptance, retry on
    // a decoupled illumination-normalized preview (useful for very dark/shadowed phone photos).
    if (
      session &&
      cv &&
      payload.orientation !== false &&
      "cols" in orientationInput &&
      !directionAccepted(prediction)
    ) {
      const stats = inspectPreviewQuality(orientationInput);
      if (stats.needsEnhancement) {
        const enhancedForOri =
          orientationInput === preview && enhancedPreview
            ? enhancedPreview
            : createEnhancedAnalysisPreview(cv, orientationInput);
        if (enhancedForOri) {
          try {
            const altPred = await predictOrientationWasm(
              ort,
              cv,
              session,
              enhancedForOri,
              "accurate",
            );
            const adopted =
              directionAccepted(altPred) && altPred.confidence > prediction.confidence + 0.08;
            report("低光照方向重试", { prediction: altPred, adopted });
            if (adopted) prediction = altPred;
          } catch {
            // Keep original prediction on fallback failure.
          } finally {
            if (enhancedForOri !== enhancedPreview) enhancedForOri.delete();
          }
        }
      }
    }
    const orientationMs = Math.round(nowMs() - orientationStart);

    // Optional ONNX document segmentation (built-in DocAligner LCNet100 or custom model)
    const extraPaperQuads: DetectedPaperQuad[] = [];
    let segmentationMs: number | undefined;
    let segmentationConfidence: number | undefined;
    let segmentationQuad: [number, number][] | null = null;
    const segOpts = resolveSegmentationOptions(payload.segmentation);
    if (cv && segOpts && payload.deskew !== false && !payload.tools?.corners) {
      const segStart = nowMs();
      try {
        const segSession = await segmentationSession(segOpts);
        const segQuad = await segmentDocumentQuadOnnx(ort, cv, segSession, bitmap, segOpts);
        if (segQuad) {
          extraPaperQuads.push(segQuad);
          segmentationConfidence = segQuad.confidence;
          segmentationQuad = segQuad.points;
        }
      } catch (segError) {
        report("文档分割模型跳过", {
          reason: segError instanceof Error ? segError.message : String(segError),
        });
      }
      segmentationMs = Math.round(nowMs() - segStart);
    }

    const orientationAccepted =
      Boolean(session) &&
      payload.orientation !== false &&
      prediction.confidence >= ORIENTATION_CONFIDENCE_THRESHOLD &&
      prediction.margin >= ORIENTATION_MARGIN_THRESHOLD &&
      prediction.consistency >= ORIENTATION_CONSISTENCY_THRESHOLD;
    const orientationApplied = orientationAccepted && prediction.orientation !== 0;
    const geometryRecommended = shouldCorrectSkew(analysis, largeAngleVerified);
    const deskewApplied =
      geometryRecommended &&
      (analysis.angleSource !== "large_angle_fallback" || orientationAccepted);
    const corrected = orientationApplied || deskewApplied;

    report("纠偏决策", {
      analysis,
      enhancedSkewRetry,
      verification,
      prediction,
      orientationAccepted,
      orientationApplied,
      geometryRecommended,
      deskewApplied,
      largeAngleVerified,
      resized,
    });

    let geometryFallbackReason: string | undefined;
    try {
      const result = await processDocumentSurface(bitmap, {
        mimeType: payload.mimeType,
        crop: payload.crop,
        deskew: payload.deskew,
        tools: payload.tools,
        enhance: payload.enhance,
        clean: payload.clean,
        cv,
        extraPaperQuads,
        diagnostics: payload.diagnostics
          ? {
              report,
              verbose: payload.diagnostics === "verbose",
              snapshotSize: payload.diagnosticSnapshots || 0,
            }
          : undefined,
        fallbackDeskew: deskewApplied && !largeAngleVerified ? analysis.angle : 0,
        rotation:
          (orientationApplied ? prediction.orientation : 0) +
          (payload.deskew === false ? 0 : deskewApplied && largeAngleVerified ? analysis.angle : 0),
      });
      result.metadata = {
        orientation: prediction.orientation,
        orientationConfidence: prediction.confidence,
        orientationMargin: prediction.margin,
        orientationConsistency: prediction.consistency,
        orientationAvailable: Boolean(session),
        orientationApplied,
        deskewAngle: analysis.angle,
        deskewConfidence: analysis.confidence,
        largeAngleVerified,
        verificationAngle: verification ? verification.angle : null,
        lowMemoryMode,
        ...result.metadata,
        segmentationApplied: Boolean(
          segmentationQuad && result.metadata.geometry?.includes("ONNX 文档分割"),
        ),
        ...(segmentationConfidence !== undefined ? { segmentationConfidence } : {}),
        ...(segmentationQuad ? { segmentationQuad } : {}),
        deskewApplied: Boolean(
          result.metadata.perspectiveApplied ||
          result.metadata.legacyDeskew ||
          (payload.deskew !== false && (deskewApplied && largeAngleVerified ? analysis.angle : 0)),
        ),
        processingMode: "standard",
        timings: {
          initMs,
          decodeMs,
          skewMs,
          orientationMs,
          ...(segmentationMs !== undefined ? { segmentationMs } : {}),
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

    if (!corrected && !resized) {
      return {
        corrected: false,
        blob: null,
        metadata: {
          geometryFallbackReason,
          orientation: prediction.orientation,
          orientationConfidence: prediction.confidence,
          deskewAngle: analysis.angle,
          deskewConfidence: analysis.confidence,
          orientationAvailable: Boolean(session),
          lowMemoryMode,
          resized: false,
          timings: {
            initMs,
            decodeMs,
            skewMs,
            orientationMs,
            totalMs: Math.round(nowMs() - started),
          },
        },
      };
    }

    const encodeStart = nowMs();
    const blob = await transformBitmapToBlob(
      bitmap,
      payload.mimeType || "image/jpeg",
      orientationApplied ? prediction.orientation : 0,
      deskewApplied ? analysis.angle : 0,
    );
    const encodeMs = Math.round(nowMs() - encodeStart);

    return {
      corrected: corrected || resized,
      blob,
      metadata: {
        geometryFallbackReason,
        orientation: prediction.orientation,
        orientationConfidence: prediction.confidence,
        orientationMargin: prediction.margin,
        orientationConsistency: prediction.consistency,
        orientationAvailable: Boolean(session),
        orientationApplied,
        deskewAngle: analysis.angle,
        deskewConfidence: analysis.confidence,
        deskewApplied,
        largeAngleVerified,
        verificationAngle: verification ? verification.angle : null,
        lowMemoryMode,
        resized,
        originalWidth: bitmap.width,
        originalHeight: bitmap.height,
        timings: {
          initMs,
          decodeMs,
          skewMs,
          orientationMs,
          encodeMs,
          totalMs: Math.round(nowMs() - started),
        },
      },
    };
  } finally {
    bitmap.close();
    if (enhancedPreview) enhancedPreview.delete();
    if (orientationInput && orientationInput !== preview && "delete" in orientationInput) {
      orientationInput.delete();
    }
    if (preview && "delete" in preview) preview.delete();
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
    const err = error as Error & { imageCorrectionFatal?: boolean };
    worker.postMessage({
      requestId: data.requestId,
      ok: false,
      error: err && err.message ? err.message : String(error),
      fatal: Boolean(err && err.imageCorrectionFatal),
    });
  }
};
