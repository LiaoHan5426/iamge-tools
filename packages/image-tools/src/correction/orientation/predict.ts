import type { CV as OpenCv, Mat } from "@techstark/opencv-js";
import type * as OrtWasm from "onnxruntime-web/wasm";
import { aggregateOrientation } from "../geometry/math.js";
import type { OrientationPrediction, OrientationStrategy } from "../types.js";

export const MODEL_INPUT_SIZE = 224;
export const MODEL_RESIZE_SHORT = 256;
export const MEAN = [0.485, 0.456, 0.406] as const;
export const STD = [0.229, 0.224, 0.225] as const;

export const EARLY_EXIT_CONFIDENCE = 0.92;
export const EARLY_EXIT_MARGIN = 0.65;

/** Convert `MODEL_INPUT_SIZE x MODEL_INPUT_SIZE` RGBA pixels to normalized CHW float tensor. */
export function rgbaToNormalizedChw(pixels: ArrayLike<number>): Float32Array {
  const channelSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const base = new Float32Array(3 * channelSize);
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

export function preprocessOrientationOpenCv(cv: OpenCv, source: Mat): Float32Array {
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
    const inv255Std0 = 1 / (255 * STD[0]);
    const inv255Std1 = 1 / (255 * STD[1]);
    const inv255Std2 = 1 / (255 * STD[2]);
    const meanStd0 = MEAN[0] / STD[0];
    const meanStd1 = MEAN[1] / STD[1];
    const meanStd2 = MEAN[2] / STD[2];
    const data = resized.data;

    for (let y = 0; y < MODEL_INPUT_SIZE; y += 1) {
      const rowOffset = (y + top) * width + left;
      const targetRow = y * MODEL_INPUT_SIZE;
      for (let x = 0; x < MODEL_INPUT_SIZE; x += 1) {
        const sourceIndex = (rowOffset + x) * 4;
        const targetIndex = targetRow + x;
        base[targetIndex] = data[sourceIndex] * inv255Std0 - meanStd0;
        base[channelSize + targetIndex] = data[sourceIndex + 1] * inv255Std1 - meanStd1;
        base[channelSize * 2 + targetIndex] = data[sourceIndex + 2] * inv255Std2 - meanStd2;
      }
    }
    return base;
  } finally {
    resized.delete();
  }
}

export function preprocessOrientationImageData(source: ImageData): Float32Array {
  const sourceCanvas = new OffscreenCanvas(source.width, source.height);
  const srcCtx = sourceCanvas.getContext("2d");
  if (!srcCtx) throw new Error("OffscreenCanvas 2D 不可用");
  srcCtx.putImageData(source, 0, 0);

  const scale = MODEL_RESIZE_SHORT / Math.min(source.width, source.height);
  const cropWidth = MODEL_INPUT_SIZE / scale;
  const cropHeight = MODEL_INPUT_SIZE / scale;
  const left = Math.max(0, (source.width - cropWidth) / 2);
  const top = Math.max(0, (source.height - cropHeight) / 2);
  const targetCanvas = new OffscreenCanvas(MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  const context = targetCanvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("OffscreenCanvas 2D 不可用");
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
  return rgbaToNormalizedChw(pixels);
}

export function buildRotatedView(base: Float32Array, turn: number): Float32Array {
  const channelSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  if (turn === 0) return base;
  const view = new Float32Array(channelSize * 3);
  const last = MODEL_INPUT_SIZE - 1;
  for (let channel = 0; channel < 3; channel += 1) {
    const cOff = channel * channelSize;
    for (let y = 0; y < MODEL_INPUT_SIZE; y += 1) {
      const dstRow = cOff + y * MODEL_INPUT_SIZE;
      for (let x = 0; x < MODEL_INPUT_SIZE; x += 1) {
        let sy = y;
        let sx = x;
        if (turn === 1) {
          sy = last - x;
          sx = y;
        } else if (turn === 2) {
          sy = last - y;
          sx = last - x;
        } else if (turn === 3) {
          sy = x;
          sx = last - y;
        }
        view[dstRow + x] = base[cOff + sy * MODEL_INPUT_SIZE + sx];
      }
    }
  }
  return view;
}

export function buildMultiViewBatch(base: Float32Array, turns: readonly number[]): Float32Array {
  const viewSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE * 3;
  const batch = new Float32Array(viewSize * turns.length);
  for (let i = 0; i < turns.length; i += 1) {
    batch.set(buildRotatedView(base, turns[i]), i * viewSize);
  }
  return batch;
}

export async function predictOrientationWasm(
  ort: typeof OrtWasm,
  cv: OpenCv | null,
  session: OrtWasm.InferenceSession,
  source: Mat | ImageData,
  strategy: OrientationStrategy = "fast",
): Promise<OrientationPrediction> {
  const base =
    "cols" in source && cv
      ? preprocessOrientationOpenCv(cv, source)
      : preprocessOrientationImageData(source as ImageData);
  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];

  if (strategy === "fast") {
    const firstOut = await session.run({
      [inputName]: new ort.Tensor("float32", base, [1, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE]),
    });
    const firstRow = Array.from((firstOut[outputName].data as Float32Array).slice(0, 4));
    const single = aggregateOrientation([firstRow]);
    if (single.confidence >= EARLY_EXIT_CONFIDENCE && single.margin >= EARLY_EXIT_MARGIN) {
      return { ...single, earlyExit: true };
    }
    const restBatch = buildMultiViewBatch(base, [1, 2, 3]);
    const restOut = await session.run({
      [inputName]: new ort.Tensor("float32", restBatch, [3, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE]),
    });
    const restValues = restOut[outputName].data as Float32Array;
    return aggregateOrientation([
      firstRow,
      Array.from(restValues.slice(0, 4)),
      Array.from(restValues.slice(4, 8)),
      Array.from(restValues.slice(8, 12)),
    ]);
  }

  const batch = buildMultiViewBatch(base, [0, 1, 2, 3]);
  const outputs = await session.run({
    [inputName]: new ort.Tensor("float32", batch, [4, 3, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE]),
  });
  const values = outputs[outputName].data as Float32Array;
  return aggregateOrientation([
    Array.from(values.slice(0, 4)),
    Array.from(values.slice(4, 8)),
    Array.from(values.slice(8, 12)),
    Array.from(values.slice(12, 16)),
  ]);
}
