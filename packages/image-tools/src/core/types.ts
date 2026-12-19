export type ImageProcessingMode = "auto" | "standard" | "low-memory" | "compatibility";
export type ProcessingMode = Exclude<ImageProcessingMode, "auto">;

export type CanvasSurface = HTMLCanvasElement | OffscreenCanvas;
export type CanvasContext2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
export type ImageSource = (HTMLImageElement | ImageBitmap | CanvasSurface) & {
  naturalWidth?: number;
  naturalHeight?: number;
};

export interface StageTimings {
  initMs?: number;
  decodeMs?: number;
  skewMs?: number;
  orientationMs?: number;
  segmentationMs?: number;
  scanMs?: number;
  renderMs?: number;
  cropMs?: number;
  enhanceMs?: number;
  cleanMs?: number;
  encodeMs?: number;
  totalMs: number;
}

export interface BrowserCapability {
  supported: boolean;
  reason: string;
  simdSupported: boolean;
  webgpuSupported?: boolean;
  workerSupported?: boolean;
  workerReason?: string;
  compatibilitySupported?: boolean;
  mode?: "compatibility";
}

export function nowMs(): number {
  if (typeof performance !== "undefined" && typeof performance.now === "function") {
    return performance.now();
  }
  return Date.now();
}
