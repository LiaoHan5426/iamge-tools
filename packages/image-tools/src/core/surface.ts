import { decodeHtmlImage } from "./decode.js";
import { nowMs, type CanvasContext2D, type CanvasSurface, type ImageSource } from "./types.js";

interface IeHtmlCanvasElement extends HTMLCanvasElement {
  msToBlob?: () => Blob;
}

export function getImageDimensions(source: ImageSource): { width: number; height: number } {
  return {
    width: source.naturalWidth || source.width,
    height: source.naturalHeight || source.height,
  };
}

export function createSurface(width: number, height: number): CanvasSurface {
  const safeWidth = Math.max(1, Math.round(width));
  const safeHeight = Math.max(1, Math.round(height));
  if (typeof document === "undefined") {
    return new OffscreenCanvas(safeWidth, safeHeight);
  }
  const surface = document.createElement("canvas");
  surface.width = safeWidth;
  surface.height = safeHeight;
  return surface;
}

export function getContext2d(surface: CanvasSurface, willReadFrequently = false): CanvasContext2D {
  const ctx = (
    willReadFrequently
      ? surface.getContext("2d", { willReadFrequently: true })
      : surface.getContext("2d")
  ) as CanvasContext2D | null;
  if (!ctx) {
    throw new Error("无法创建 Canvas 2D 上下文");
  }
  return ctx;
}

export function releaseSurface(surface: CanvasSurface | null | undefined): void {
  if (!surface) return;
  surface.width = 1;
  surface.height = 1;
}

export function scaleToLimit(
  width: number,
  height: number,
  maxPixels: number,
  maxSide: number,
  shortSide = 0,
): [number, number] {
  const ratio = Math.min(
    1,
    Math.sqrt(maxPixels / Math.max(1, width * height)),
    maxSide / Math.max(1, Math.max(width, height)),
    (shortSide || Infinity) / Math.max(1, Math.min(width, height)),
  );
  return [Math.max(1, Math.floor(width * ratio)), Math.max(1, Math.floor(height * ratio))];
}

/**
 * Encode a Canvas / OffscreenCanvas to Blob with full IE11 compatibility:
 * convertToBlob -> toBlob -> msToBlob (IE11 native) -> toDataURL fallback.
 */
export function canvasToBlob(
  surface: CanvasSurface,
  mimeType: string,
  quality = 0.92,
): Promise<Blob> {
  if ("convertToBlob" in surface && typeof surface.convertToBlob === "function") {
    return surface.convertToBlob({ type: mimeType, quality });
  }
  const htmlCanvas = surface as IeHtmlCanvasElement;
  return new Promise<Blob>((resolve, reject) => {
    const complete = (blob: Blob | null) => {
      if (blob) resolve(blob);
      else reject(new Error("图片编码失败"));
    };

    if (typeof htmlCanvas.toBlob === "function") {
      htmlCanvas.toBlob(complete, mimeType, quality);
      return;
    }

    if (typeof htmlCanvas.msToBlob === "function" && mimeType === "image/png") {
      try {
        complete(htmlCanvas.msToBlob());
        return;
      } catch {
        // Fallback to toDataURL below.
      }
    }

    try {
      const dataUrl = htmlCanvas.toDataURL(mimeType, quality);
      const parts = dataUrl.split(",");
      const binary = atob(parts[1] || "");
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i);
      }
      complete(new Blob([bytes], { type: mimeType }));
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

export function readBlobAsArrayBuffer(file: Blob): Promise<ArrayBuffer> {
  if (typeof file.arrayBuffer === "function") {
    return file.arrayBuffer();
  }
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener("load", () => resolve(reader.result as ArrayBuffer));
    reader.addEventListener("error", () => reject(reader.error || new Error("文件读取失败")));
    reader.addEventListener("abort", () => reject(reader.error || new Error("文件读取中断")));
    reader.readAsArrayBuffer(file);
  });
}

/**
 * Draw `source` onto a temporary surface scaled so its longest side is at most `maxSide`,
 * returning the resulting `ImageData` and scaled dimensions before releasing the surface.
 */
export function sampleSurface(
  source: ImageSource,
  maxSide: number,
  highQuality = false,
): { width: number; height: number; imageData: ImageData } {
  const { width: srcWidth, height: srcHeight } = getImageDimensions(source);
  const longest = Math.max(srcWidth, srcHeight);
  const scale = longest > maxSide ? maxSide / longest : 1;
  const width = Math.max(1, Math.round(srcWidth * scale));
  const height = Math.max(1, Math.round(srcHeight * scale));
  const surface = createSurface(width, height);
  try {
    const context = getContext2d(surface, true);
    if (highQuality) {
      context.imageSmoothingEnabled = true;
      context.imageSmoothingQuality = "high";
    }
    context.drawImage(source, 0, 0, width, height);
    return { width, height, imageData: context.getImageData(0, 0, width, height) };
  } finally {
    releaseSurface(surface);
  }
}

export function isWorkerScope(): boolean {
  return typeof document === "undefined";
}

/**
 * Decode `file` onto a temporary surface, run `apply`, and re-encode as PNG/JPEG.
 * Shared by standalone `cleanImageFile` and `enhanceImageFile`.
 */
export async function runSurfaceTransform<T>(
  file: Blob,
  apply: (surface: CanvasSurface) => T,
): Promise<{
  blob: Blob;
  width: number;
  height: number;
  decodeMs: number;
  encodeMs: number;
  totalMs: number;
  output: T;
}> {
  if (!file || !file.size) throw new Error("请选择非空图片文件");
  const started = nowMs();
  const decodeStart = nowMs();
  const image = await decodeHtmlImage(file);
  const decodeMs = Math.round(nowMs() - decodeStart);
  const { width, height } = getImageDimensions(image);
  const surface = createSurface(width, height);
  try {
    getContext2d(surface, true).drawImage(image, 0, 0, width, height);
    const output = apply(surface);
    const encodeStart = nowMs();
    const mimeType = file.type === "image/png" ? "image/png" : "image/jpeg";
    const blob = await canvasToBlob(surface, mimeType, 0.92);
    return {
      blob,
      width,
      height,
      decodeMs,
      encodeMs: Math.round(nowMs() - encodeStart),
      totalMs: Math.round(nowMs() - started),
      output,
    };
  } finally {
    releaseSurface(surface);
  }
}
