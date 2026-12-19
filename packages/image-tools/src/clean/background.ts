import type { CV as OpenCv } from "@techstark/opencv-js";
import { createSurface, getContext2d, releaseSurface } from "../core/surface.js";
import type { CanvasSurface } from "../core/types.js";

export interface BackgroundNormalizeParams {
  strength: number;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return value | 0;
}

/**
 * Separable 1D max filter (morphological dilation approximation) on RGB buffer for JS fallback.
 */
function dilateAndBlurRgb(
  src: Uint8ClampedArray,
  width: number,
  height: number,
  radius: number,
): Uint8Array {
  const r = Math.max(2, Math.min(18, Math.round(radius)));
  const temp = new Uint8Array(width * height * 3);
  const dilated = new Uint8Array(width * height * 3);

  // Horizontal max
  for (let y = 0; y < height; y += 1) {
    const rowSrc = y * width * 4;
    const rowDst = y * width * 3;
    for (let x = 0; x < width; x += 1) {
      let mr = 0;
      let mg = 0;
      let mb = 0;
      const x0 = Math.max(0, x - r);
      const x1 = Math.min(width - 1, x + r);
      for (let xx = x0; xx <= x1; xx += 2) {
        const idx = rowSrc + xx * 4;
        if (src[idx] > mr) mr = src[idx];
        if (src[idx + 1] > mg) mg = src[idx + 1];
        if (src[idx + 2] > mb) mb = src[idx + 2];
      }
      const dstIdx = rowDst + x * 3;
      temp[dstIdx] = mr;
      temp[dstIdx + 1] = mg;
      temp[dstIdx + 2] = mb;
    }
  }

  // Vertical max
  const stride = width * 3;
  for (let x = 0; x < width; x += 1) {
    const col = x * 3;
    for (let y = 0; y < height; y += 1) {
      let mr = 0;
      let mg = 0;
      let mb = 0;
      const y0 = Math.max(0, y - r);
      const y1 = Math.min(height - 1, y + r);
      for (let yy = y0; yy <= y1; yy += 2) {
        const idx = yy * stride + col;
        if (temp[idx] > mr) mr = temp[idx];
        if (temp[idx + 1] > mg) mg = temp[idx + 1];
        if (temp[idx + 2] > mb) mb = temp[idx + 2];
      }
      const dstIdx = y * stride + col;
      dilated[dstIdx] = mr;
      dilated[dstIdx + 1] = mg;
      dilated[dstIdx + 2] = mb;
    }
  }

  // Smooth the illumination field with a separable box blur
  const blurR = Math.max(2, Math.round(r * 0.75));
  const win = blurR * 2 + 1;
  const invWin = 1 / win;
  const out = new Uint8Array(width * height * 3);

  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    let sr = dilated[row] * (blurR + 1);
    let sg = dilated[row + 1] * (blurR + 1);
    let sb = dilated[row + 2] * (blurR + 1);
    for (let k = 1; k <= blurR; k += 1) {
      const idx = row + Math.min(width - 1, k) * 3;
      sr += dilated[idx];
      sg += dilated[idx + 1];
      sb += dilated[idx + 2];
    }
    for (let x = 0; x < width; x += 1) {
      const dst = row + x * 3;
      temp[dst] = Math.round(sr * invWin);
      temp[dst + 1] = Math.round(sg * invWin);
      temp[dst + 2] = Math.round(sb * invWin);
      const addIdx = row + Math.min(width - 1, x + blurR + 1) * 3;
      const subIdx = row + Math.max(0, x - blurR) * 3;
      sr += dilated[addIdx] - dilated[subIdx];
      sg += dilated[addIdx + 1] - dilated[subIdx + 1];
      sb += dilated[addIdx + 2] - dilated[subIdx + 2];
    }
  }

  for (let x = 0; x < width; x += 1) {
    const col = x * 3;
    let sr = temp[col] * (blurR + 1);
    let sg = temp[col + 1] * (blurR + 1);
    let sb = temp[col + 2] * (blurR + 1);
    for (let k = 1; k <= blurR; k += 1) {
      const idx = Math.min(height - 1, k) * stride + col;
      sr += temp[idx];
      sg += temp[idx + 1];
      sb += temp[idx + 2];
    }
    for (let y = 0; y < height; y += 1) {
      const dst = y * stride + col;
      out[dst] = Math.round(sr * invWin);
      out[dst + 1] = Math.round(sg * invWin);
      out[dst + 2] = Math.round(sb * invWin);
      const addIdx = Math.min(height - 1, y + blurR + 1) * stride + col;
      const subIdx = Math.max(0, y - blurR) * stride + col;
      sr += temp[addIdx] - temp[subIdx];
      sg += temp[addIdx + 1] - temp[subIdx + 1];
      sb += temp[addIdx + 2] - temp[subIdx + 2];
    }
  }

  return out;
}

/**
 * Remove uneven shadows, yellow paper cast, and lighting gradients using illumination
 * field division normalization while preserving dark ink and colored stamps.
 */
export function normalizePaperBackground(
  surface: CanvasSurface,
  params: BackgroundNormalizeParams,
  cv?: OpenCv | null,
): "opencv" | "js" {
  const strength = Math.max(0, Math.min(1, params.strength));
  if (strength <= 0.001) return cv ? "opencv" : "js";

  const ctx = getContext2d(surface, true);
  const { width, height } = surface;
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;

  // Estimate background illumination at a compact working resolution (~280px long side)
  const scale = Math.min(1, 280 / Math.max(width, height));
  const sw = Math.max(8, Math.round(width * scale));
  const sh = Math.max(8, Math.round(height * scale));

  if (
    cv &&
    typeof cv.resize === "function" &&
    typeof cv.morphologyEx === "function" &&
    typeof cv.GaussianBlur === "function"
  ) {
    const src = cv.matFromImageData(imageData);
    const small = new cv.Mat();
    const closed = new cv.Mat();
    const smooth = new cv.Mat();
    const bgFull = new cv.Mat();
    const kernelSize = Math.max(9, Math.round(Math.min(sw, sh) * 0.08) * 2 + 1);
    const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(kernelSize, kernelSize));
    try {
      cv.resize(src, small, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
      cv.morphologyEx(small, closed, cv.MORPH_CLOSE, kernel);
      const blurK = Math.max(7, Math.round(kernelSize * 0.7) * 2 + 1);
      cv.GaussianBlur(closed, smooth, new cv.Size(blurK, blurK), 0, 0, cv.BORDER_DEFAULT);
      cv.resize(smooth, bgFull, new cv.Size(width, height), 0, 0, cv.INTER_LINEAR);

      const bgData = bgFull.data;
      const invStrength = 1 - strength;
      for (let i = 0; i < data.length; i += 4) {
        const br = bgData[i] < 64 ? 64 : bgData[i];
        const bgVal = bgData[i + 1] < 64 ? 64 : bgData[i + 1];
        const bb = bgData[i + 2] < 64 ? 64 : bgData[i + 2];
        const nr = clampByte((data[i] * 252) / br);
        const ng = clampByte((data[i + 1] * 252) / bgVal);
        const nb = clampByte((data[i + 2] * 252) / bb);
        data[i] = clampByte(data[i] * invStrength + nr * strength);
        data[i + 1] = clampByte(data[i + 1] * invStrength + ng * strength);
        data[i + 2] = clampByte(data[i + 2] * invStrength + nb * strength);
      }
      ctx.putImageData(imageData, 0, 0);
      return "opencv";
    } finally {
      kernel.delete();
      src.delete();
      small.delete();
      closed.delete();
      smooth.delete();
      bgFull.delete();
    }
  }

  // Pure-TS fallback (IE11 safe)
  const smallSurface = createSurface(sw, sh);
  try {
    const sCtx = getContext2d(smallSurface, true);
    sCtx.drawImage(surface, 0, 0, sw, sh);
    const smallPixels = sCtx.getImageData(0, 0, sw, sh).data;
    const radius = Math.max(4, Math.round(Math.min(sw, sh) * 0.05));
    const bgSmall = dilateAndBlurRgb(smallPixels, sw, sh, radius);

    const invStrength = 1 - strength;
    const scaleX = (sw - 1) / Math.max(1, width - 1);
    const scaleY = (sh - 1) / Math.max(1, height - 1);
    for (let y = 0; y < height; y += 1) {
      const fy = y * scaleY;
      const y0 = fy | 0;
      const y1 = y0 < sh - 1 ? y0 + 1 : sh - 1;
      const wy = fy - y0;
      const iwy = 1 - wy;
      const row0 = y0 * sw * 3;
      const row1 = y1 * sw * 3;
      const dstRow = y * width * 4;
      for (let x = 0; x < width; x += 1) {
        const fx = x * scaleX;
        const x0 = fx | 0;
        const x1 = x0 < sw - 1 ? x0 + 1 : sw - 1;
        const wx = fx - x0;
        const iwx = 1 - wx;
        const a = row0 + x0 * 3;
        const b = row0 + x1 * 3;
        const c = row1 + x0 * 3;
        const d = row1 + x1 * 3;
        const w00 = iwx * iwy;
        const w10 = wx * iwy;
        const w01 = iwx * wy;
        const w11 = wx * wy;
        const br = Math.max(
          64,
          bgSmall[a] * w00 + bgSmall[b] * w10 + bgSmall[c] * w01 + bgSmall[d] * w11,
        );
        const bgVal = Math.max(
          64,
          bgSmall[a + 1] * w00 + bgSmall[b + 1] * w10 + bgSmall[c + 1] * w01 + bgSmall[d + 1] * w11,
        );
        const bb = Math.max(
          64,
          bgSmall[a + 2] * w00 + bgSmall[b + 2] * w10 + bgSmall[c + 2] * w01 + bgSmall[d + 2] * w11,
        );
        const i = dstRow + x * 4;
        const nr = clampByte((data[i] * 252) / br);
        const ng = clampByte((data[i + 1] * 252) / bgVal);
        const nb = clampByte((data[i + 2] * 252) / bb);
        data[i] = clampByte(data[i] * invStrength + nr * strength);
        data[i + 1] = clampByte(data[i + 1] * invStrength + ng * strength);
        data[i + 2] = clampByte(data[i + 2] * invStrength + nb * strength);
      }
    }
    ctx.putImageData(imageData, 0, 0);
    return "js";
  } finally {
    releaseSurface(smallSurface);
  }
}
