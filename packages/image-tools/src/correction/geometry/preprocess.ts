import type { CV as OpenCv, Mat } from "@techstark/opencv-js";

export interface PreviewQualityStats {
  median: number;
  contrastSpan: number;
  quadrantDiff: number;
  needsEnhancement: boolean;
}

/**
 * Inspect luminance dynamic range and quadrant lighting uniformity on a compact RGBA preview.
 * Used purely to decide whether the decoupled analysis branch should build a normalized copy
 * (never modifies the main image).
 */
export function inspectPreviewQuality(source: Mat): PreviewQualityStats {
  const w = source.cols;
  const h = source.rows;
  const data = source.data;
  const step = Math.max(2, Math.floor(Math.min(w, h) / 72));
  const samples: number[] = [];
  const qSum = [0, 0, 0, 0];
  const qCount = [0, 0, 0, 0];
  const halfW = w >> 1;
  const halfH = h >> 1;

  for (let y = Math.floor(h * 0.1); y < h * 0.9; y += step) {
    for (let x = Math.floor(w * 0.1); x < w * 0.9; x += step) {
      const idx = (y * w + x) * 4;
      const lum = (data[idx] * 77 + data[idx + 1] * 150 + data[idx + 2] * 29) >> 8;
      samples.push(lum);
      const q = (y >= halfH ? 2 : 0) + (x >= halfW ? 1 : 0);
      qSum[q] += lum;
      qCount[q] += 1;
    }
  }

  if (!samples.length) {
    return { median: 200, contrastSpan: 180, quadrantDiff: 0, needsEnhancement: false };
  }
  samples.sort((a, b) => a - b);
  const p10 = samples[Math.floor(samples.length * 0.1)];
  const median = samples[samples.length >> 1];
  const p90 = samples[Math.floor(samples.length * 0.9)];
  const contrastSpan = p90 - p10;

  let minQ = 255;
  let maxQ = 0;
  for (let q = 0; q < 4; q += 1) {
    if (!qCount[q]) continue;
    const mean = qSum[q] / qCount[q];
    if (mean < minQ) minQ = mean;
    if (mean > maxQ) maxQ = mean;
  }
  const quadrantDiff = maxQ - minQ;

  // Trigger decoupled analysis preprocessing for low-contrast, dark-gray, or unevenly lit images.
  const needsEnhancement = contrastSpan < 130 || median < 175 || quadrantDiff > 35;
  return { median, contrastSpan, quadrantDiff, needsEnhancement };
}

/**
 * Create a lighting-normalized, locally contrast-enhanced RGBA Mat copy for skew & orientation
 * analysis only. Caller owns the returned Mat and must call `.delete()`.
 */
export function createEnhancedAnalysisPreview(cv: OpenCv, source: Mat): Mat | null {
  if (
    typeof cv.cvtColor !== "function" ||
    typeof cv.resize !== "function" ||
    typeof cv.morphologyEx !== "function" ||
    typeof cv.GaussianBlur !== "function"
  ) {
    return null;
  }

  const w = source.cols;
  const h = source.rows;
  const sw = Math.max(16, Math.round((w * 192) / Math.max(w, h)));
  const sh = Math.max(16, Math.round((h * 192) / Math.max(w, h)));
  const kernelSize = Math.max(9, Math.round(Math.min(sw, sh) * 0.08) * 2 + 1);

  const gray = new cv.Mat();
  const small = new cv.Mat();
  const closed = new cv.Mat();
  const smooth = new cv.Mat();
  const bg = new cv.Mat();
  const normalized = new cv.Mat(h, w, cv.CV_8UC1);
  const enhanced = new cv.Mat();
  const outRgba = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(kernelSize, kernelSize));

  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
    cv.resize(gray, small, new cv.Size(sw, sh), 0, 0, cv.INTER_AREA);
    cv.morphologyEx(small, closed, cv.MORPH_CLOSE, kernel);
    const blurK = Math.max(7, Math.round(kernelSize * 0.7) * 2 + 1);
    cv.GaussianBlur(closed, smooth, new cv.Size(blurK, blurK), 0, 0, cv.BORDER_DEFAULT);
    cv.resize(smooth, bg, new cv.Size(w, h), 0, 0, cv.INTER_LINEAR);

    const gData = gray.data;
    const bData = bg.data;
    const nData = normalized.data;
    for (let i = 0; i < gData.length; i += 1) {
      const denom = bData[i] < 56 ? 56 : bData[i];
      const val = (gData[i] * 248) / denom;
      nData[i] = val >= 255 ? 255 : val <= 0 ? 0 : val | 0;
    }

    const createClaheFn =
      typeof cv.createCLAHE === "function"
        ? () => cv.createCLAHE(2.0, new cv.Size(8, 8))
        : typeof cv.CLAHE === "function"
          ? () => new cv.CLAHE(2.0, new cv.Size(8, 8))
          : null;

    if (createClaheFn) {
      const clahe = createClaheFn();
      try {
        clahe.apply(normalized, enhanced);
      } finally {
        clahe.delete();
      }
      cv.cvtColor(enhanced, outRgba, cv.COLOR_GRAY2RGBA);
    } else {
      cv.cvtColor(normalized, outRgba, cv.COLOR_GRAY2RGBA);
    }
    return outRgba;
  } catch {
    outRgba.delete();
    return null;
  } finally {
    kernel.delete();
    gray.delete();
    small.delete();
    closed.delete();
    smooth.delete();
    bg.delete();
    normalized.delete();
    enhanced.delete();
  }
}
