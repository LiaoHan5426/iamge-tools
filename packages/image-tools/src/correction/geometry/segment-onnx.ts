import type { CV as OpenCv } from "@techstark/opencv-js";
import type * as OrtWasm from "onnxruntime-web/wasm";
import { createSurface, getContext2d, releaseSurface } from "../../core/surface.js";
import type { ImageSource } from "../../core/types.js";
import type { DocumentSegmentationOptions, Point2D } from "../types.js";
import type { DetectedPaperQuad } from "./contour.js";
import { isValidQuad, quadArea } from "./math.js";

/** Built-in Apache-2.0 DocAligner LCNet100 corner-heatmap ONNX model relative asset path. */
export const DEFAULT_SEGMENTATION_MODEL = "models/docaligner-lcnet100.onnx";

function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

function orderQuadClockwise(pts: Point2D[], normalized = false): Point2D[] | null {
  if (pts.length !== 4) return null;
  const sums = pts.map((p) => p[0] + p[1]);
  const diffs = pts.map((p) => p[0] - p[1]);
  let tl = 0;
  let br = 0;
  let tr = 0;
  let bl = 0;
  for (let i = 1; i < 4; i += 1) {
    if (sums[i] < sums[tl]) tl = i;
    if (sums[i] > sums[br]) br = i;
    if (diffs[i] > diffs[tr]) tr = i;
    if (diffs[i] < diffs[bl]) bl = i;
  }
  if (new Set([tl, tr, br, bl]).size !== 4) return null;
  const ordered: Point2D[] = [pts[tl], pts[tr], pts[br], pts[bl]];
  const checkPts: Point2D[] = normalized
    ? ordered.map(([x, y]): Point2D => [x * 1000, y * 1000])
    : ordered;
  return isValidQuad(checkPts) ? ordered : null;
}

function isNearlyFullFrame(quad: Point2D[]): boolean {
  const frame: Point2D[] = [
    [0, 0],
    [1, 0],
    [1, 1],
    [0, 1],
  ];
  return quad.every(
    (p, idx) => Math.abs(p[0] - frame[idx][0]) <= 0.008 && Math.abs(p[1] - frame[idx][1]) <= 0.008,
  );
}

function unpadCoord(normalized: number, padRatio: number): number {
  if (padRatio <= 0) return clamp01(normalized);
  const inner = 1 - 2 * padRatio;
  return inner > 0.1 ? clamp01((normalized - padRatio) / inner) : clamp01(normalized);
}

/**
 * Decode DocAligner-style 4-channel corner heatmaps `[1, 4, H, W]` (TL, TR, BR, BL).
 * Mirrors official `DocsaidLab/DocAligner` postprocessing:
 * threshold (< t -> 0) -> uint8 -> Otsu binarize -> largest connected contour centroid.
 */
function decodeCornerHeatmaps(
  cv: OpenCv,
  outData: Float32Array | number[],
  maskW: number,
  maskH: number,
  threshold: number,
  padRatio: number,
): DetectedPaperQuad | null {
  const maskPixels = maskW * maskH;
  const heatMat = new cv.Mat(maskH, maskW, cv.CV_8UC1);
  const binMat = new cv.Mat(maskH, maskW, cv.CV_8UC1);
  const rawPoints: Point2D[] = [];
  let minPeak = 1;

  try {
    const hData = heatMat.data;
    for (let ch = 0; ch < 4; ch += 1) {
      const offset = ch * maskPixels;
      let peak = -Infinity;
      let peakX = 0;
      let peakY = 0;
      for (let i = 0; i < maskPixels; i += 1) {
        const v = Number(outData[offset + i]);
        if (v > peak) {
          peak = v;
          peakY = (i / maskW) | 0;
          peakX = i - peakY * maskW;
        }
      }
      if (!Number.isFinite(peak) || peak < threshold) return null;
      if (peak < minPeak) minPeak = peak;

      for (let i = 0; i < maskPixels; i += 1) {
        const v = Number(outData[offset + i]);
        hData[i] = v >= threshold ? Math.min(255, Math.max(0, Math.round(v * 255))) : 0;
      }

      cv.threshold(heatMat, binMat, 0, 255, cv.THRESH_BINARY | cv.THRESH_OTSU);

      const contours = new cv.MatVector();
      const hierarchy = new cv.Mat();
      let cx = peakX;
      let cy = peakY;
      try {
        cv.findContours(binMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
        let bestIdx = -1;
        let bestArea = 0;
        for (let i = 0; i < contours.size(); i += 1) {
          const cnt = contours.get(i);
          const area = cv.contourArea(cnt);
          cnt.delete();
          if (area > bestArea) {
            bestArea = area;
            bestIdx = i;
          }
        }
        if (bestIdx >= 0) {
          const bestCnt = contours.get(bestIdx);
          try {
            // Sub-pixel intensity-weighted centroid (w = prob^2) inside the winning Otsu blob
            const rect = cv.boundingRect(bestCnt);
            let sumW = 0;
            let sumX = 0;
            let sumY = 0;
            const xEnd = Math.min(maskW, rect.x + rect.width);
            const yEnd = Math.min(maskH, rect.y + rect.height);
            for (let y = Math.max(0, rect.y); y < yEnd; y += 1) {
              const rowOff = y * maskW;
              for (let x = Math.max(0, rect.x); x < xEnd; x += 1) {
                if (binMat.data[rowOff + x] === 0) continue;
                const prob = Number(outData[offset + rowOff + x]);
                if (prob < threshold) continue;
                const w = prob * prob;
                sumW += w;
                sumX += x * w;
                sumY += y * w;
              }
            }
            if (sumW > 1e-6) {
              cx = sumX / sumW;
              cy = sumY / sumW;
            } else {
              const m = cv.moments(bestCnt, false);
              if (m.m00 > 1e-6) {
                cx = m.m10 / m.m00;
                cy = m.m01 / m.m00;
              }
            }
          } finally {
            bestCnt.delete();
          }
        }
      } finally {
        contours.delete();
        hierarchy.delete();
      }

      rawPoints.push([
        unpadCoord((cx + 0.5) / maskW, padRatio),
        unpadCoord((cy + 0.5) / maskH, padRatio),
      ]);
    }
  } finally {
    heatMat.delete();
    binMat.delete();
  }

  const ordered = orderQuadClockwise(rawPoints, true);
  if (!ordered) return null;

  // Apply a tiny outward safety margin (0.6% from centroid) so corners never slice 1-2px into
  // paper borders or trigger JPEG chroma-ringing false positives along high-contrast dark rims.
  const cx = (ordered[0][0] + ordered[1][0] + ordered[2][0] + ordered[3][0]) * 0.25;
  const cy = (ordered[0][1] + ordered[1][1] + ordered[2][1] + ordered[3][1]) * 0.25;
  const expanded: Point2D[] = ordered.map(([x, y]): Point2D => [
    clamp01(cx + (x - cx) * 1.012),
    clamp01(cy + (y - cy) * 1.012),
  ]);

  const area = quadArea(expanded);
  // Skip trivial near-full-frame quads (>94% area): classical sub-pixel deskew + border crop
  // handles thin scanner rims without introducing coarse 128x128 heatmap shear or blur.
  if (area < 0.12 || area > 0.94 || isNearlyFullFrame(expanded)) return null;

  return {
    name: "ONNX 文档分割 (DocAligner)",
    points: expanded,
    confidence: Number(clamp01(minPeak).toFixed(3)),
    fromNeuralSegmentation: true,
  };
}

/**
 * Decode binary foreground document mask `[1, 1|2, H', W']` (logits or probabilities).
 */
function decodeBinaryMask(
  cv: OpenCv,
  outData: Float32Array | number[],
  channels: number,
  maskW: number,
  maskH: number,
  threshold: number,
  padRatio: number,
): DetectedPaperQuad | null {
  let minVal = Infinity;
  let maxVal = -Infinity;
  const maskPixels = maskW * maskH;
  const fgOffset = channels >= 2 ? maskPixels : 0;
  for (let i = 0; i < maskPixels; i += 4) {
    const v = Number(outData[fgOffset + i]);
    if (v < minVal) minVal = v;
    if (v > maxVal) maxVal = v;
  }
  const applySigmoid = minVal < -0.05 || maxVal > 1.05;

  const maskMat = new cv.Mat(maskH, maskW, cv.CV_8UC1);
  const cleanMat = new cv.Mat();
  const kernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(7, 7));
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();

  try {
    const mData = maskMat.data;
    let fgSum = 0;
    let fgCount = 0;
    for (let i = 0; i < maskPixels; i += 1) {
      let prob: number;
      if (channels >= 2 && applySigmoid) {
        const bg = Number(outData[i]);
        const fg = Number(outData[maskPixels + i]);
        const m = Math.max(bg, fg);
        const eFg = Math.exp(fg - m);
        prob = eFg / (Math.exp(bg - m) + eFg);
      } else {
        const raw = Number(outData[fgOffset + i]);
        prob = applySigmoid ? 1 / (1 + Math.exp(-raw)) : raw;
      }
      if (prob >= threshold) {
        mData[i] = 255;
        fgSum += prob;
        fgCount += 1;
      } else {
        mData[i] = 0;
      }
    }

    cv.morphologyEx(maskMat, cleanMat, cv.MORPH_CLOSE, kernel);
    cv.morphologyEx(cleanMat, cleanMat, cv.MORPH_OPEN, kernel);
    cv.findContours(cleanMat, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);

    let bestIndex = -1;
    let bestArea = 0;
    const totalArea = maskW * maskH;
    for (let i = 0; i < contours.size(); i += 1) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      cnt.delete();
      if (area >= totalArea * 0.14 && area <= totalArea * 0.98 && area > bestArea) {
        bestArea = area;
        bestIndex = i;
      }
    }
    if (bestIndex < 0) return null;

    const cnt = contours.get(bestIndex);
    const hull = new cv.Mat();
    const approx = new cv.Mat();
    try {
      cv.convexHull(cnt, hull, false, true);
      const peri = cv.arcLength(hull, true);
      for (const eps of [0.02, 0.035, 0.05, 0.07]) {
        cv.approxPolyDP(hull, approx, eps * peri, true);
        if (approx.rows === 4) {
          const pts: Point2D[] = [];
          for (let r = 0; r < 4; r += 1) {
            pts.push([approx.data32S[r * 2], approx.data32S[r * 2 + 1]]);
          }
          const ordered = orderQuadClockwise(pts);
          if (ordered && quadArea(ordered) >= totalArea * 0.14) {
            const invW = 1 / Math.max(1, maskW - 1);
            const invH = 1 / Math.max(1, maskH - 1);
            const normalized = ordered.map(([x, y]): Point2D => [
              unpadCoord(x * invW, padRatio),
              unpadCoord(y * invH, padRatio),
            ]);
            if (quadArea(normalized) > 0.94 || isNearlyFullFrame(normalized)) return null;
            return {
              name: "ONNX 文档分割掩码",
              points: normalized,
              confidence: fgCount > 0 ? Number(clamp01(fgSum / fgCount).toFixed(3)) : 0.75,
              fromNeuralSegmentation: true,
            };
          }
        }
      }
      return null;
    } finally {
      cnt.delete();
      hull.delete();
      approx.delete();
    }
  } finally {
    kernel.delete();
    maskMat.delete();
    cleanMat.delete();
    contours.delete();
    hierarchy.delete();
  }
}

/**
 * Dual-mode ONNX document segmentation & corner-detection inference helper.
 *
 * Supports:
 * 1. Built-in Apache-2.0 DocAligner LCNet100 corner-heatmap model (`[1, 3, 256, 256] BGR / 255 -> [1, 4, H, W]`)
 * 2. Custom binary document-mask ONNX models (`[1, 3, H, W] -> [1, 1|2, H', W']`)
 *
 * Returns normalized `[0..1]` corner coordinates ready for `scanDocument()`'s ink/red-stamp
 * and perspective-stretch safety rails.
 */
export async function segmentDocumentQuadOnnx(
  ort: typeof OrtWasm,
  cv: OpenCv,
  session: OrtWasm.InferenceSession,
  source: ImageSource,
  options: DocumentSegmentationOptions = {},
): Promise<DetectedPaperQuad | null> {
  if (
    typeof cv.findContours !== "function" ||
    typeof cv.approxPolyDP !== "function" ||
    typeof cv.convexHull !== "function"
  ) {
    return null;
  }

  const isDocAlignerDefault =
    options.outputType === "corner-heatmap" ||
    !options.modelUrl ||
    options.modelUrl.toLowerCase().includes("docaligner");

  const size = Math.max(64, Math.min(512, Math.round(options.inputSize ?? 256)));
  const channelOrder = options.channelOrder ?? (isDocAlignerDefault ? "bgr" : "rgb");
  const mean = options.mean ?? (isDocAlignerDefault ? [0, 0, 0] : [0.485, 0.456, 0.406]);
  const std = options.std ?? (isDocAlignerDefault ? [1, 1, 1] : [0.229, 0.224, 0.225]);
  const padRatio = Math.max(0, Math.min(0.25, options.padRatio ?? (isDocAlignerDefault ? 0.1 : 0)));

  const surface = createSurface(size, size);
  let rgba: Uint8ClampedArray;
  try {
    const ctx = getContext2d(surface, true);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    if (padRatio > 0) {
      const pad = Math.round(size * padRatio);
      ctx.fillStyle = "#000";
      ctx.fillRect(0, 0, size, size);
      ctx.drawImage(source, pad, pad, size - pad * 2, size - pad * 2);
    } else {
      ctx.drawImage(source, 0, 0, size, size);
    }
    rgba = ctx.getImageData(0, 0, size, size).data;
  } finally {
    releaseSurface(surface);
  }

  const plane = size * size;
  const tensorData = new Float32Array(3 * plane);
  const c0 = channelOrder === "bgr" ? 2 : 0;
  const c1 = 1;
  const c2 = channelOrder === "bgr" ? 0 : 2;
  for (let i = 0; i < plane; i += 1) {
    const j = i * 4;
    tensorData[i] = (rgba[j + c0] / 255 - mean[0]) / std[0];
    tensorData[plane + i] = (rgba[j + c1] / 255 - mean[1]) / std[1];
    tensorData[plane * 2 + i] = (rgba[j + c2] / 255 - mean[2]) / std[2];
  }

  const inputName = session.inputNames[0];
  const outputName = session.outputNames[0];
  const tensor = new ort.Tensor("float32", tensorData, [1, 3, size, size]);
  const outputs = await session.run({ [inputName]: tensor });
  const outTensor = outputs[outputName];
  if (!outTensor) return null;

  const dims = outTensor.dims;
  const outData = outTensor.data as Float32Array | number[];
  const maskH = dims.length >= 2 ? Number(dims[dims.length - 2]) : size;
  const maskW = dims.length >= 1 ? Number(dims[dims.length - 1]) : size;
  const channels = dims.length === 4 ? Number(dims[1]) : 1;
  if (maskW < 16 || maskH < 16) return null;

  const resolvedType =
    options.outputType && options.outputType !== "auto"
      ? options.outputType
      : channels === 4
        ? "corner-heatmap"
        : "mask";

  if (resolvedType === "corner-heatmap" && channels >= 4) {
    return decodeCornerHeatmaps(cv, outData, maskW, maskH, options.threshold ?? 0.3, padRatio);
  }

  return decodeBinaryMask(cv, outData, channels, maskW, maskH, options.threshold ?? 0.5, padRatio);
}
