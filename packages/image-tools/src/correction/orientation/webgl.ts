import * as ort from "onnxruntime-web/webgl";
import { assetUrl } from "../../core/ort.js";
import {
  createSurface,
  getContext2d,
  getImageDimensions,
  releaseSurface,
} from "../../core/surface.js";
import type { CanvasSurface, ImageSource } from "../../core/types.js";
import type { DiagnosticReport } from "../diagnostics.js";
import { aggregateOrientation } from "../geometry/math.js";
import type { OrientationPrediction, OrientationStrategy } from "../types.js";
import {
  buildRotatedView,
  EARLY_EXIT_CONFIDENCE,
  EARLY_EXIT_MARGIN,
  MODEL_INPUT_SIZE,
  MODEL_RESIZE_SHORT,
  rgbaToNormalizedChw,
} from "./predict.js";
import { resolveDirection } from "./refine.js";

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
  const { width, height } = getImageDimensions(bitmap);
  let source: ImageSource = bitmap;
  let preview: CanvasSurface | null = null;
  const target = createSurface(MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  try {
    if (Math.max(width, height) > 640) {
      const ratio = 640 / Math.max(width, height);
      preview = createSurface(
        Math.max(1, Math.round(width * ratio)),
        Math.max(1, Math.round(height * ratio)),
      );
      getContext2d(preview).drawImage(bitmap, 0, 0, preview.width, preview.height);
      source = preview;
    }
    const dim = getImageDimensions(source);
    const side = (Math.min(dim.width, dim.height) * MODEL_INPUT_SIZE) / MODEL_RESIZE_SHORT;
    const x = (dim.width - side) / 2;
    const y = (dim.height - side) / 2;
    const context = getContext2d(target, true);
    context.drawImage(source, x, y, side, side, 0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
    return rgbaToNormalizedChw(context.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE).data);
  } finally {
    if (preview) releaseSurface(preview);
    releaseSurface(target);
  }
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
