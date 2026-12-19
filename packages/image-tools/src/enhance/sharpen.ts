import type { CV as OpenCv } from "@techstark/opencv-js";
import { getContext2d } from "../core/surface.js";
import type { CanvasSurface } from "../core/types.js";

export interface SharpenParams {
  amount: number;
  radius: number;
  threshold: number;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return value | 0;
}

function separableBoxBlurRgb(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  const r = Math.max(1, Math.min(8, Math.round(radius)));
  const windowSize = r * 2 + 1;
  const invWindow = 1 / windowSize;
  const temp = new Uint8Array(width * height * 3);
  const out = new Uint8Array(width * height * 3);

  // Horizontal pass
  for (let y = 0; y < height; y += 1) {
    const rowSrc = y * width * 4;
    const rowDst = y * width * 3;
    let sr = src[rowSrc] * (r + 1);
    let sg = src[rowSrc + 1] * (r + 1);
    let sb = src[rowSrc + 2] * (r + 1);
    for (let k = 1; k <= r; k += 1) {
      const cx = k < width ? k : width - 1;
      const idx = rowSrc + cx * 4;
      sr += src[idx];
      sg += src[idx + 1];
      sb += src[idx + 2];
    }
    for (let x = 0; x < width; x += 1) {
      const dstIdx = rowDst + x * 3;
      temp[dstIdx] = Math.round(sr * invWindow);
      temp[dstIdx + 1] = Math.round(sg * invWindow);
      temp[dstIdx + 2] = Math.round(sb * invWindow);

      const addX = x + r + 1 < width ? x + r + 1 : width - 1;
      const subX = x - r > 0 ? x - r : 0;
      const addIdx = rowSrc + addX * 4;
      const subIdx = rowSrc + subX * 4;
      sr += src[addIdx] - src[subIdx];
      sg += src[addIdx + 1] - src[subIdx + 1];
      sb += src[addIdx + 2] - src[subIdx + 2];
    }
  }

  // Vertical pass
  const stride = width * 3;
  for (let x = 0; x < width; x += 1) {
    const colOff = x * 3;
    let sr = temp[colOff] * (r + 1);
    let sg = temp[colOff + 1] * (r + 1);
    let sb = temp[colOff + 2] * (r + 1);
    for (let k = 1; k <= r; k += 1) {
      const cy = k < height ? k : height - 1;
      const idx = cy * stride + colOff;
      sr += temp[idx];
      sg += temp[idx + 1];
      sb += temp[idx + 2];
    }
    for (let y = 0; y < height; y += 1) {
      const dstIdx = y * stride + colOff;
      out[dstIdx] = Math.round(sr * invWindow);
      out[dstIdx + 1] = Math.round(sg * invWindow);
      out[dstIdx + 2] = Math.round(sb * invWindow);

      const addY = y + r + 1 < height ? y + r + 1 : height - 1;
      const subY = y - r > 0 ? y - r : 0;
      const addIdx = addY * stride + colOff;
      const subIdx = subY * stride + colOff;
      sr += temp[addIdx] - temp[subIdx];
      sg += temp[addIdx + 1] - temp[subIdx + 1];
      sb += temp[addIdx + 2] - temp[subIdx + 2];
    }
  }

  return out;
}

export function applySharpen(
  surface: CanvasSurface,
  params: SharpenParams,
  cv?: OpenCv | null,
): "opencv" | "js" {
  const amount = Math.max(0, Math.min(2.5, params.amount));
  if (amount <= 0.001) return cv ? "opencv" : "js";
  const radius = Math.max(0.5, Math.min(6, params.radius));
  const threshold = Math.max(0, Math.min(64, params.threshold));

  const ctx = getContext2d(surface, true);
  const { width, height } = surface;
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;

  if (cv && typeof cv.GaussianBlur === "function") {
    const src = cv.matFromImageData(imageData);
    const blurred = new cv.Mat();
    try {
      const ksize = Math.max(3, Math.round(radius * 2) * 2 + 1);
      cv.GaussianBlur(src, blurred, new cv.Size(ksize, ksize), radius, radius, cv.BORDER_DEFAULT);
      if (threshold <= 0 && typeof cv.addWeighted === "function") {
        const dst = new cv.Mat();
        try {
          cv.addWeighted(src, 1 + amount, blurred, -amount, 0, dst);
          data.set(dst.data);
          // Preserve full alpha
          for (let i = 3; i < data.length; i += 4) data[i] = 255;
        } finally {
          dst.delete();
        }
      } else {
        const blurData = blurred.data;
        const len = data.length;
        for (let i = 0; i < len; i += 4) {
          const dr = data[i] - blurData[i];
          const dg = data[i + 1] - blurData[i + 1];
          const db = data[i + 2] - blurData[i + 2];
          if (Math.abs(dr) >= threshold) data[i] = clampByte(data[i] + dr * amount);
          if (Math.abs(dg) >= threshold) data[i + 1] = clampByte(data[i + 1] + dg * amount);
          if (Math.abs(db) >= threshold) data[i + 2] = clampByte(data[i + 2] + db * amount);
        }
      }
      ctx.putImageData(imageData, 0, 0);
      return "opencv";
    } finally {
      src.delete();
      blurred.delete();
    }
  }

  // Pure-TS separable box-blur USM fallback (IE11 safe).
  const blurred = separableBoxBlurRgb(data, width, height, radius);
  const pixelCount = width * height;
  for (let p = 0; p < pixelCount; p += 1) {
    const i = p * 4;
    const j = p * 3;
    const dr = data[i] - blurred[j];
    const dg = data[i + 1] - blurred[j + 1];
    const db = data[i + 2] - blurred[j + 2];
    if (Math.abs(dr) >= threshold) data[i] = clampByte(data[i] + dr * amount);
    if (Math.abs(dg) >= threshold) data[i + 1] = clampByte(data[i + 1] + dg * amount);
    if (Math.abs(db) >= threshold) data[i + 2] = clampByte(data[i + 2] + db * amount);
  }
  ctx.putImageData(imageData, 0, 0);
  return "js";
}
