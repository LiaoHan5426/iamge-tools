/* oxlint-disable unicorn/require-post-message-target-origin -- DedicatedWorkerGlobalScope.postMessage does not accept targetOrigin */
import { sampleSurface } from "../../core/surface.js";
import type { DiagnosticReport } from "../diagnostics.js";
import { largestInnerRectangle } from "../geometry/math.js";
import { directionAccepted } from "../orientation/refine.js";
import type {
  ImageCorrectionResult,
  WorkerPayload,
  WorkerRequest,
  WorkerResponse,
} from "../types.js";

export const ANALYSIS_PREVIEW_MAX = 768;
export const MAX_IMAGE_PIXELS = 16000000;

export interface CorrectionWorkerScope {
  addEventListener(type: "message", listener: (event: MessageEvent<WorkerRequest>) => void): void;
  postMessage(message: WorkerResponse): void;
}

export { directionAccepted as isOrientationAccepted };

export function createPreviewImageData(bitmap: ImageBitmap): ImageData {
  return sampleSurface(bitmap, ANALYSIS_PREVIEW_MAX, true).imageData;
}

export async function transformBitmapToBlob(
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

export function bindWorkerHandler(
  worker: CorrectionWorkerScope,
  handler: (payload: WorkerPayload, report: DiagnosticReport) => Promise<ImageCorrectionResult>,
): void {
  worker.addEventListener("message", async ({ data }) => {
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
      const result = await handler(data.payload, report);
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
  });
}
