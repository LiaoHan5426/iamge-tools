import "./imageCorrectionV11Core.js";
import { shouldCorrectSkew } from "./imageCorrectionMath.js";
import { analyzeSkewLowMemory } from "./imageCorrectionLowMemory.js";
import { decodeImageBitmapRaw } from "./imageCorrectionBitmap.js";
import { largestInnerRectangle } from "./imageCorrectionCrop.js";
import type { CorrectionWorkerScope, Report } from "./imageCorrection.worker.js";
import type {
  ImageCorrectionMetadata,
  ImageCorrectionResult,
  OrientationPrediction,
  WorkerPayload,
} from "./types.js";

const worker = self as unknown as CorrectionWorkerScope;

const ANALYSIS_PREVIEW_MAX = 768;
const MAX_IMAGE_PIXELS = 16000000;
const ORIENTATION_CONFIDENCE_THRESHOLD = 0.6;
const ORIENTATION_MARGIN_THRESHOLD = 0.3;
const ORIENTATION_CONSISTENCY_THRESHOLD = 0.75;

function createPreview(bitmap: ImageBitmap) {
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = longest > ANALYSIS_PREVIEW_MAX ? ANALYSIS_PREVIEW_MAX / longest : 1;
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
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
) {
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
  // 对抗部分浏览器旋转插值产生的透明边缘，编码前统一垫白。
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
  report: Report,
): Promise<ImageCorrectionResult> {
  report("开始解码图片", { inputBytes: payload.arrayBuffer.byteLength });
  const bitmap = await decodeImageBitmapRaw(
    new Blob([payload.arrayBuffer], { type: payload.mimeType }),
  );
  try {
    report("解码完成，开始纯 JS 倾斜分析", { width: bitmap.width, height: bitmap.height });
    const resized = bitmap.width * bitmap.height > MAX_IMAGE_PIXELS;
    if (Math.max(bitmap.width, bitmap.height) / Math.min(bitmap.width, bitmap.height) > 20)
      throw new Error("图片长宽比超过 20:1");
    const preview = createPreview(bitmap);
    const analysis = analyzeSkewLowMemory(preview);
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
      prediction,
      orientationAccepted,
      orientationApplied,
      deskewApplied,
      orientationReason: !orientationAvailable
        ? "方向识别不可用"
        : !orientationAccepted
          ? "方向识别置信度、差值或一致性未达阈值"
          : !orientationApplied
            ? "识别为正向，无需方向旋转"
            : "执行方向旋转",
      deskewReason: deskewApplied
        ? "执行倾斜纠正"
        : "未满足小角度纠偏条件：confidence >= 0.65、lineCount >= 8、0.3 <= |angle| <= 10",
      orientationThresholds: {
        confidence: ORIENTATION_CONFIDENCE_THRESHOLD,
        margin: ORIENTATION_MARGIN_THRESHOLD,
        consistency: ORIENTATION_CONSISTENCY_THRESHOLD,
      },
      previewWidth: preview.width,
      previewHeight: preview.height,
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
    let geometryFallbackReason: string;
    try {
      const result = await worker.imageCorrectionV11Core.process(bitmap, {
        mimeType: payload.mimeType,
        crop: payload.crop,
        deskew: payload.deskew,
        tools: payload.tools,
        rotation: orientationApplied ? prediction.orientation : 0,
        fallbackDeskew: deskewApplied ? analysis.angle : 0,
      });
      result.metadata = {
        ...metadata,
        ...result.metadata,
        deskewApplied: Boolean(result.metadata.perspectiveApplied || result.metadata.legacyDeskew),
        processingMode: "low-memory",
      };
      return result;
    } catch (error) {
      geometryFallbackReason = error.message;
      report("V11 处理失败，回退原 Worker 纠偏", { reason: geometryFallbackReason });
      if (
        payload.tools ||
        payload.deskew === false ||
        payload.crop === false ||
        payload.orientation === false
      )
        throw error;
    }
    metadata.geometryFallbackReason = geometryFallbackReason;
    if (!corrected && !resized) return { corrected: false, blob: null, metadata };
    report("开始旋转和编码输出", { orientationApplied, deskewApplied, resized });
    return {
      corrected: corrected || resized,
      blob: await transformBitmapToBlob(
        bitmap,
        payload.mimeType,
        orientationApplied ? prediction.orientation : 0,
        deskewApplied ? analysis.angle : 0,
      ),
      metadata,
    };
  } finally {
    bitmap.close();
  }
}

worker.onmessage = async ({ data }) => {
  try {
    const result = await correctImage(data.payload, (stage, details) => {
      worker.postMessage({ requestId: data.requestId, diagnostic: true, stage, details });
    });
    worker.postMessage({ requestId: data.requestId, ok: true, result });
  } catch (error) {
    worker.postMessage({
      requestId: data.requestId,
      ok: false,
      error: error && error.message ? error.message : String(error),
      fatal: false,
    });
  }
};
