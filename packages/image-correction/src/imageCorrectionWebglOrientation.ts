import * as ort from "onnxruntime-web/webgl";
import { aggregateOrientation } from "./imageCorrectionMath.js";
import { assetUrl } from "./imageCorrectionOrtAssets.js";

import type { OrientationPrediction } from "./types.js";

type Surface = (HTMLImageElement | HTMLCanvasElement | ImageBitmap | OffscreenCanvas) & {
  naturalWidth?: number;
  naturalHeight?: number;
};
const page = window as typeof window & {
  imageCorrectionV11Core: {
    refineDirection(
      image: Surface,
      predict: (source: Surface) => Promise<OrientationPrediction>,
    ): Promise<OrientationPrediction>;
  };
};

const MODEL_INPUT_SIZE = 224;
const MODEL_RESIZE_SHORT = 256;
const MEAN = [0.485, 0.456, 0.406];
const STD = [0.229, 0.224, 0.225];

let sessionPromise: Promise<ort.InferenceSession> | null;

function orientationSession() {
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

function preprocessOrientation(bitmap: Surface) {
  // DeepBlue 的 WebGL 后端需要页面 document；该模型不能在 Worker 内初始化。
  const canvas = document.createElement("canvas");
  // Match the standalone page: resample large images before the center crop.
  const width = bitmap.naturalWidth || bitmap.width;
  const height = bitmap.naturalHeight || bitmap.height;
  let preview: HTMLCanvasElement;
  if (Math.max(width, height) > 640) {
    preview = document.createElement("canvas");
    const ratio = 640 / Math.max(width, height);
    preview.width = Math.max(1, Math.round(width * ratio));
    preview.height = Math.max(1, Math.round(height * ratio));
    preview.getContext("2d").drawImage(bitmap, 0, 0, preview.width, preview.height);
    bitmap = preview;
  }
  const side =
    (Math.min(bitmap.naturalWidth || bitmap.width, bitmap.naturalHeight || bitmap.height) *
      MODEL_INPUT_SIZE) /
    MODEL_RESIZE_SHORT;
  const x = ((bitmap.naturalWidth || bitmap.width) - side) / 2;
  const y = ((bitmap.naturalHeight || bitmap.height) - side) / 2;
  canvas.width = MODEL_INPUT_SIZE;
  canvas.height = MODEL_INPUT_SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) throw new Error("页面 Canvas 2D 不可用");
  context.drawImage(bitmap, x, y, side, side, 0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE);
  if (preview) preview.width = preview.height = 1;
  const pixels = context.getImageData(0, 0, MODEL_INPUT_SIZE, MODEL_INPUT_SIZE).data;
  const channelSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const base = new Float32Array(channelSize * 3);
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

function rotatedView(base: Float32Array, turn: number) {
  const channelSize = MODEL_INPUT_SIZE * MODEL_INPUT_SIZE;
  const view = new Float32Array(channelSize * 3);
  for (let channel = 0; channel < 3; channel += 1) {
    for (let y = 0; y < MODEL_INPUT_SIZE; y += 1) {
      for (let x = 0; x < MODEL_INPUT_SIZE; x += 1) {
        const [sourceY, sourceX] = rotatedCoordinate(turn, y, x);
        view[channel * channelSize + y * MODEL_INPUT_SIZE + x] =
          base[channel * channelSize + sourceY * MODEL_INPUT_SIZE + sourceX];
      }
    }
  }
  return view;
}

/**
 * 低内存浏览器在页面主线程执行 WebGL 方向识别；图像旋转仍交给 Worker，避免阻塞页面。
 */
export async function predictImageOrientationWebgl(
  file: Blob | Surface,
): Promise<OrientationPrediction> {
  const decoded = file instanceof Blob ? await createImageBitmap(file) : null;
  const bitmap = file instanceof Blob ? decoded : file;
  async function predict(surface: Surface) {
    const session = await orientationSession();
    const base = preprocessOrientation(surface);
    const outputs: number[][] = [];
    for (let turn = 0; turn < 4; turn += 1) {
      const result = await session.run({
        [session.inputNames[0]]: new ort.Tensor("float32", rotatedView(base, turn), [
          1,
          3,
          MODEL_INPUT_SIZE,
          MODEL_INPUT_SIZE,
        ]),
      });
      outputs.push(Array.from(result[session.outputNames[0]].data as Float32Array));
    }
    return aggregateOrientation(outputs);
  }
  try {
    return await page.imageCorrectionV11Core.refineDirection(bitmap, predict);
  } finally {
    if (decoded) decoded.close();
  }
}
