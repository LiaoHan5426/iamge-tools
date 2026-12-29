import * as ort from "onnxruntime-web/webgl";
import { assetUrl } from "../../core/ort.js";
import { getImageDimensions } from "../../core/surface.js";
import type { ImageSource } from "../../core/types.js";
import type { DiagnosticReport } from "../diagnostics.js";
import { aggregateOrientation } from "../geometry/math.js";
import type { OrientationPrediction, OrientationStrategy } from "../types.js";
import { buildRotatedView, MEAN, MODEL_INPUT_SIZE, MODEL_RESIZE_SHORT, STD } from "./predict.js";
import { resolveDirection } from "./refine.js";

const EARLY_EXIT_CONFIDENCE = 0.92;
const EARLY_EXIT_MARGIN = 0.65;

let sessionPromise: Promise<ort.InferenceSession> | null = null;

function orientationSession(): Promise<ort.InferenceSession> {
  if (sessionPromise) return sessionPromise;
  sessionPromise = ort.InferenceSession.create(
    assetUrl(import.meta.url, "models/inference-webgl.onnx"),
    {
      executionProviders: ["webgl"],
      graphOptimizationLevel: "all",
    },
  );
  sessionPromise = sessionPromise.catch((error) => {
    sessionPromise = null;
    throw error;
  });
  return sessionPromise;
}

function preprocessOrientation(bitmap: ImageSource): Float32Array {
  const canvas = document.createElement("canvas");
  const { width, height } = getImageDimensions(bitmap);
  let source: ImageSource = bitmap;
  let preview: HTMLCanvasElement | null = null;
  if (Math.max(width, height) > 640) {
    preview = document.createElement("canvas");
    const ratio = 640 / Math.max(width, height);
    preview.width = Math.max(1, Math.round(width * ratio));
    preview.height = Math.max(1, Math.round(height * ratio));
    preview.getContext("2d")?.drawImage(bitmap, 0, 0, preview.width, preview.height);
    source = preview;
  }
  const dim = getImageDimensions(source);
  const side = (Math.min(dim.width, dim.height) * MODEL_INPUT_SIZE) / MODEL_RESIZE_SHORT;
  const x = (dim.width - side) / 2;
  const y = (dim.height - side) / 2;
  canvas.width = MODEL_INPUT_SIZE;
  canvas.height = MODEL_INPUT_SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("页面 Canvas 2D 不可用");
  context.drawImage(source, x, y, side, side, 0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  if (preview) {
    preview.width = 1;
    preview.height = 1;
  }
  const pixels = context.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE).data;
  const channelSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const base = new Float32Array(channelSize * 3);
  const inv255Std0 = 1 / (255 * STD[0]);
  const inv255Std1 = 1 / (255 * STD[1]);
  const inv255Std2 = 1 / (255 * STD[2]);
  const meanStd0 = MEAN[0] / STD[0];
  const meanStd1 = MEAN[1] / STD[1];
  const meanStd2 = MEAN[2] / STD[2];

  for (let index = 0; index < channelSize; index += 1) {
    const sourceIndex = index * 4;
    base[index] = pixels[sourceIndex] * inv255Std0 - meanStd0;
    base[channelSize + index] = pixels[sourceIndex + 1] * inv255Std1 - meanStd1;
    base[channelSize * 2 + index] = pixels[sourceIndex + 2] * inv255Std2 - meanStd2;
  }
  return base;
}

/**
 * Main-thread WebGL orientation prediction used by low-memory and compatibility paths.
 * Applies adaptive early-exit when strategy is "fast" to avoid 4 serial GPU round-trips.
 */
export async function predictImageOrientationWebgl(
  file: Blob | ImageSource,
  strategy: OrientationStrategy = "fast",
  report?: DiagnosticReport,
): Promise<OrientationPrediction> {
  const decoded =
    file instanceof Blob && typeof createImageBitmap === "function"
      ? await createImageBitmap(file)
      : null;
  const bitmap = (decoded || file) as ImageSource;

  const predict = async (surface: ImageSource): Promise<OrientationPrediction> => {
    const session = await orientationSession();
    const base = preprocessOrientation(surface);
    const inputName = session.inputNames[0];
    const outputName = session.outputNames[0];

    const outputs: number[][] = [];
    for (let turn = 0; turn < 4; turn += 1) {
      const result = await session.run({
        [inputName]: new ort.Tensor("float32", buildRotatedView(base, turn), [
          1,
          3,
          MODEL_INPUT_SIZE,
          MODEL_INPUT_SIZE,
        ]),
      });
      outputs.push(Array.from(result[outputName].data as Float32Array));
      if (turn === 0 && strategy === "fast") {
        const single = aggregateOrientation(outputs);
        if (single.confidence >= EARLY_EXIT_CONFIDENCE && single.margin >= EARLY_EXIT_MARGIN) {
          return { ...single, earlyExit: true };
        }
      }
    }
    return aggregateOrientation(outputs);
  };

  try {
    return await resolveDirection(bitmap, predict, undefined, report);
  } finally {
    if (decoded) decoded.close();
  }
}
