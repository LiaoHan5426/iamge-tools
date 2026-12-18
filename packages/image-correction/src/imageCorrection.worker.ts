import "./imageCorrectionV11Core.js";
import cvModule from "@techstark/opencv-js";
import * as ort from "onnxruntime-web/wasm";
import {
  aggregateOrientation,
  selectSkewResult,
  shouldCorrectSkew,
} from "./imageCorrectionMath.js";
import { initializeOpenCvModule } from "./imageCorrectionRuntime.js";
import { analyzeSkewLowMemory } from "./imageCorrectionLowMemory.js";
import { decodeImageBitmapRaw } from "./imageCorrectionBitmap.js";
import { assetUrl, configureOrtWasmPaths } from "./imageCorrectionOrtAssets.js";
import { largestInnerRectangle } from "./imageCorrectionCrop.js";

import type { CV as OpenCv, Mat } from "@techstark/opencv-js";
import type {
  ImageCorrectionResult,
  OrientationPrediction,
  WorkerPayload,
  WorkerRequest,
  WorkerResponse,
} from "./types.js";

export type Report = (stage: string, details: Record<string, unknown>) => void;
export interface CorrectionWorkerScope {
  onmessage: (event: MessageEvent<WorkerRequest>) => void;
  postMessage(message: WorkerResponse): void;
  imageCorrectionV11Core: {
    process(
      bitmap: ImageBitmap,
      options: Pick<WorkerPayload, "mimeType" | "crop" | "deskew" | "tools"> & {
        rotation: number;
        fallbackDeskew: number;
      },
    ): Promise<ImageCorrectionResult>;
    refineDirection(
      bitmap: ImageBitmap,
      predict: (canvas: OffscreenCanvas) => Promise<OrientationPrediction>,
      initial: OrientationPrediction,
    ): Promise<OrientationPrediction>;
  };
}

const worker = self as unknown as CorrectionWorkerScope;

const ANALYSIS_PREVIEW_MAX = 768;
// OpenCV.js 会同时持有原图、旋转结果和编码缓冲，限制像素数以控制浏览器峰值内存。
const MAX_IMAGE_PIXELS = 16000000;
const ORIENTATION_CONFIDENCE_THRESHOLD = 0.6;
const ORIENTATION_MARGIN_THRESHOLD = 0.3;
const ORIENTATION_CONSISTENCY_THRESHOLD = 0.75;
const MODEL_INPUT_SIZE = 224;
const MODEL_RESIZE_SHORT = 256;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let cvPromise: Promise<OpenCv>;
let sessionPromise: Promise<ort.InferenceSession>;

function openCv() {
  if (cvPromise) return cvPromise;
  cvPromise = markInitializationFailure(
    initializeOpenCvModule(cvModule) as Promise<OpenCv>,
    "OpenCV",
  );
  return cvPromise;
}

function markInitializationFailure<T>(promise: Promise<T>, stage: string): Promise<T> {
  return promise.catch((cause) => {
    const detail = cause && cause.message ? cause.message : String(cause);
    const error = new Error(`${stage} 初始化失败：${detail || "浏览器内存不足或 WASM 不兼容"}`);
    throw Object.assign(error, { imageCorrectionFatal: true });
  });
}

function orientationSession() {
  if (sessionPromise) return sessionPromise;
  sessionPromise = markInitializationFailure(
    (async () => {
      configureOrtWasmPaths(ort, import.meta.url);
      return ort.InferenceSession.create(assetUrl(import.meta.url, "models/inference.onnx"), {
        executionProviders: ["wasm"],
        graphOptimizationLevel: "all",
      });
    })(),
    "方向模型",
  );
  return sessionPromise;
}

function createPreview(cv: OpenCv, bitmap: ImageBitmap) {
  const longest = Math.max(bitmap.width, bitmap.height);
  const scale = longest > ANALYSIS_PREVIEW_MAX ? ANALYSIS_PREVIEW_MAX / longest : 1;
  const width = Math.max(1, Math.round(bitmap.width * scale));
  const height = Math.max(1, Math.round(bitmap.height * scale));
  const canvas = new OffscreenCanvas(width, height);
  const context = canvas.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, width, height);
  return cv.matFromImageData(context.getImageData(0, 0, width, height));
}

function createPreviewImageData(bitmap: ImageBitmap) {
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

function analyzeSkew(cv: OpenCv, source: Mat) {
  const gray = new cv.Mat();
  const blurred = new cv.Mat();
  const edges = new cv.Mat();
  const detected = new cv.Mat();
  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);
    cv.Canny(blurred, edges, 50, 150, 3, false);
    const minimumLineLength = Math.max(8, Math.floor(Math.min(source.cols, source.rows) * 0.15));
    cv.HoughLinesP(edges, detected, 1, Math.PI / 360, 75, minimumLineLength, 19);
    const lines = [];
    for (let index = 0; index + 3 < detected.data32S.length; index += 4) {
      const x1 = detected.data32S[index];
      const y1 = detected.data32S[index + 1];
      const x2 = detected.data32S[index + 2];
      const y2 = detected.data32S[index + 3];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const length = Math.hypot(dx, dy);
      const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      const residual = ((((angle + 45) % 90) + 90) % 90) - 45;
      lines.push({
        length,
        residual,
        accepted: length >= minimumLineLength && Math.abs(residual) <= 10,
      });
    }
    return selectSkewResult(lines);
  } finally {
    gray.delete();
    blurred.delete();
    edges.delete();
    detected.delete();
  }
}

function rotateBound(cv: OpenCv, source: Mat, angle: number) {
  const center = new cv.Point(source.cols / 2, source.rows / 2);
  const matrix = cv.getRotationMatrix2D(center, angle, 1);
  const radians = (angle * Math.PI) / 180;
  const cosine = Math.abs(Math.cos(radians));
  const sine = Math.abs(Math.sin(radians));
  const width = Math.ceil(source.rows * sine + source.cols * cosine);
  const height = Math.ceil(source.rows * cosine + source.cols * sine);
  matrix.doublePtr(0, 2)[0] += width / 2 - center.x;
  matrix.doublePtr(1, 2)[0] += height / 2 - center.y;
  const target = new cv.Mat();
  cv.warpAffine(
    source,
    target,
    matrix,
    new cv.Size(width, height),
    cv.INTER_LINEAR,
    cv.BORDER_CONSTANT,
    new cv.Scalar(255, 255, 255, 255),
  );
  matrix.delete();
  return target;
}

function preprocessOrientation(cv: OpenCv, source: Mat) {
  const scale = MODEL_RESIZE_SHORT / Math.min(source.cols, source.rows);
  const width = Math.max(MODEL_INPUT_SIZE, Math.round(source.cols * scale));
  const height = Math.max(MODEL_INPUT_SIZE, Math.round(source.rows * scale));
  const resized = new cv.Mat();
  try {
    cv.resize(source, resized, new cv.Size(width, height), 0, 0, cv.INTER_LINEAR);
    const top = Math.max(0, Math.floor((height - MODEL_INPUT_SIZE) / 2));
    const left = Math.max(0, Math.floor((width - MODEL_INPUT_SIZE) / 2));
    const channelSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
    const base = new Float32Array(3 * channelSize);
    for (let y = 0; y < MODEL_INPUT_SIZE; y += 1) {
      for (let x = 0; x < MODEL_INPUT_SIZE; x += 1) {
        const sourceIndex = ((y + top) * width + x + left) * 4;
        const targetIndex = y * MODEL_INPUT_SIZE + x;
        base[targetIndex] = (resized.data[sourceIndex] / 255 - MEAN[0]) / STD[0];
        base[channelSize + targetIndex] = (resized.data[sourceIndex + 1] / 255 - MEAN[1]) / STD[1];
        base[channelSize * 2 + targetIndex] =
          (resized.data[sourceIndex + 2] / 255 - MEAN[2]) / STD[2];
      }
    }
    return base;
  } finally {
    resized.delete();
  }
}

function preprocessOrientationImageData(source: ImageData) {
  const sourceCanvas = new OffscreenCanvas(source.width, source.height);
  sourceCanvas.getContext("2d").putImageData(source, 0, 0);
  const scale = MODEL_RESIZE_SHORT / Math.min(source.width, source.height);
  const cropWidth = MODEL_INPUT_SIZE / scale;
  const cropHeight = MODEL_INPUT_SIZE / scale;
  const left = Math.max(0, (source.width - cropWidth) / 2);
  const top = Math.max(0, (source.height - cropHeight) / 2);
  const targetCanvas = new OffscreenCanvas(MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  const context = targetCanvas.getContext("2d", { willReadFrequently: true });
  context.imageSmoothingEnabled = true;
  context.imageSmoothingQuality = "high";
  context.drawImage(
    sourceCanvas,
    left,
    top,
    cropWidth,
    cropHeight,
    0,
    0,
    MODEL_INPUT_SIZE,
    MODEL_INPUT_SIZE,
  );
  const pixels = context.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE).data;
  const channelSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const base = new Float32Array(3 * channelSize);
  for (let index = 0; index < channelSize; index += 1) {
    const sourceIndex = index * 4;
    base[index] = (pixels[sourceIndex] / 255 - MEAN[0]) / STD[0];
    base[channelSize + index] = (pixels[sourceIndex + 1] / 255 - MEAN[1]) / STD[1];
    base[channelSize * 2 + index] = (pixels[sourceIndex + 2] / 255 - MEAN[2]) / STD[2];
  }
  return base;
}

function rotatedCoordinate(turn: number, y: number, x: number): [number, number] {
  const last = MODEL_INPUT_SIZE - 1;
  if (turn === 1) return [last - x, y];
  if (turn === 2) return [last - y, last - x];
  if (turn === 3) return [x, last - y];
  return [y, x];
}

function fourViewBatch(base: Float32Array) {
  const channelSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const viewSize = channelSize * 3;
  const batch = new Float32Array(viewSize * 4);
  for (let turn = 0; turn < 4; turn += 1) {
    for (let channel = 0; channel < 3; channel += 1) {
      for (let y = 0; y < MODEL_INPUT_SIZE; y += 1) {
        for (let x = 0; x < MODEL_INPUT_SIZE; x += 1) {
          const [sourceY, sourceX] = rotatedCoordinate(turn, y, x);
          batch[turn * viewSize + channel * channelSize + y * MODEL_INPUT_SIZE + x] =
            base[channel * channelSize + sourceY * MODEL_INPUT_SIZE + sourceX];
        }
      }
    }
  }
  return batch;
}

async function predictOrientation(
  cv: OpenCv | null,
  session: ort.InferenceSession,
  source: Mat | ImageData,
): Promise<OrientationPrediction> {
  const base =
    "cols" in source ? preprocessOrientation(cv, source) : preprocessOrientationImageData(source);
  const batch = fourViewBatch(base);
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const outputs = await session.run({
    [inputName]: new ort.Tensor("float32", batch, [4, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE]),
  });
  const values = outputs[outputName].data as Float32Array;
  return aggregateOrientation(
    [0, 1, 2, 3].map((index) => Array.from(values.slice(index * 4, index * 4 + 4))),
  );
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
  // Canvas 正角为顺时针；imgLean/OpenCV 的纠偏角正数为逆时针。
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
  const lowMemoryMode = Boolean(payload.lowMemoryMode);
  report("开始初始化 WASM 方向模型和 OpenCV", { lowMemoryMode });
  // 32 位 Chromium 创建 ORT 会话时可能直接耗尽 WASM 地址空间；兼容路径只做小角度纠偏。
  const session =
    lowMemoryMode || payload.orientation === false ? null : await orientationSession();
  const cv = lowMemoryMode ? null : await openCv();
  report("运行库就绪，开始解码图片", { orientationAvailable: Boolean(session) });
  const bitmap = await decodeImageBitmapRaw(
    new Blob([payload.arrayBuffer], { type: payload.mimeType }),
  );
  let preview: Mat | ImageData;
  let orientationInput: Mat | ImageData;
  try {
    report("解码完成，开始倾斜分析", { width: bitmap.width, height: bitmap.height });
    const resized = bitmap.width * bitmap.height > MAX_IMAGE_PIXELS;
    if (Math.max(bitmap.width, bitmap.height) / Math.min(bitmap.width, bitmap.height) > 20)
      throw new Error("图片长宽比超过 20:1");
    preview = lowMemoryMode ? createPreviewImageData(bitmap) : createPreview(cv, bitmap);
    const analysis = "cols" in preview ? analyzeSkew(cv, preview) : analyzeSkewLowMemory(preview);

    let largeAngleVerified = false;
    let verification: ReturnType<typeof analyzeSkew> | null = null;
    orientationInput = preview;
    if ("cols" in preview && analysis.angleSource === "large_angle_fallback") {
      const prealigned = rotateBound(cv, preview, analysis.angle);
      verification = analyzeSkew(cv, prealigned);
      largeAngleVerified =
        verification.angleSource === "small_angle" &&
        verification.lineCount >= 8 &&
        verification.confidence >= 0.65 &&
        Math.abs(verification.angle) <= 0.75;
      if (largeAngleVerified) orientationInput = prealigned;
      else prealigned.delete();
    }

    let prediction =
      session && payload.orientation !== false
        ? await predictOrientation(cv, session, orientationInput)
        : {
            orientation: 0,
            confidence: 0,
            margin: 0,
            consistency: 0,
          };
    if (session && payload.orientation !== false && !largeAngleVerified) {
      prediction = await worker.imageCorrectionV11Core
        .refineDirection(
          bitmap,
          (canvas) =>
            predictOrientation(
              null,
              session,
              canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height),
            ),
          prediction,
        )
        .catch(() => prediction);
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
      prediction,
      orientationAccepted,
      orientationApplied,
      geometryRecommended,
      deskewApplied,
      largeAngleVerified,
      verification,
      orientationReason: !session
        ? "方向识别不可用"
        : !orientationAccepted
          ? "方向识别置信度、差值或一致性未达阈值"
          : !orientationApplied
            ? "识别为正向，无需方向旋转"
            : "执行方向旋转",
      deskewReason: deskewApplied
        ? "执行倾斜纠正"
        : !geometryRecommended
          ? "倾斜角度、置信度、线条数或大角度复核未满足条件"
          : "大角度纠偏需要方向识别通过阈值",
      orientationThresholds: {
        confidence: ORIENTATION_CONFIDENCE_THRESHOLD,
        margin: ORIENTATION_MARGIN_THRESHOLD,
        consistency: ORIENTATION_CONSISTENCY_THRESHOLD,
      },
      resized,
    });
    let geometryFallbackReason: string;
    try {
      const result = await worker.imageCorrectionV11Core.process(bitmap, {
        mimeType: payload.mimeType,
        crop: payload.crop,
        deskew: payload.deskew,
        tools: payload.tools,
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
        deskewApplied: Boolean(
          result.metadata.perspectiveApplied ||
          result.metadata.legacyDeskew ||
          (payload.deskew !== false && (deskewApplied && largeAngleVerified ? analysis.angle : 0)),
        ),
        processingMode: "standard",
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
        },
      };
    }

    report("开始旋转和编码输出", { orientationApplied, deskewApplied, resized });
    const blob = await transformBitmapToBlob(
      bitmap,
      payload.mimeType,
      orientationApplied ? prediction.orientation : 0,
      deskewApplied ? analysis.angle : 0,
    );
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
      },
    };
  } finally {
    bitmap.close();
    if (orientationInput && orientationInput !== preview && "delete" in orientationInput)
      orientationInput.delete();
    if (preview && "delete" in preview) preview.delete();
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
      fatal: Boolean(error && error.imageCorrectionFatal),
    });
  }
};
