import type { CV as OpenCv, Mat } from "@techstark/opencv-js";
import { createSurface, getContext2d, releaseSurface } from "../../core/surface.js";
import type { CanvasSurface } from "../../core/types.js";
import { selectSkewResult, type SkewAnalysis } from "./math.js";

const DEFAULT_MAX_ANGLE = 10;
const DEFAULT_ANGLE_STEP = 0.25;

function luminance(data: Uint8ClampedArray, index: number): number {
  return (data[index] * 77 + data[index + 1] * 150 + data[index + 2] * 29) >> 8;
}

function percentile(values: number[], ratio: number): number {
  if (!values.length) return 255;
  const sorted = [...values];
  sorted.sort((left, right) => left - right);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

function projectionScore(
  points: readonly { x: number; y: number; weight: number }[],
  width: number,
  height: number,
  angle: number,
): { score: number; lineCount: number } {
  const tangent = Math.tan((angle * Math.PI) / 180);
  const offset = Math.ceil(Math.abs(tangent) * width) + 2;
  const histogram = new Float64Array(height + offset * 2 + 4);
  let total = 0;
  for (let i = 0; i < points.length; i += 1) {
    const pt = points[i];
    const row = Math.round(pt.y - tangent * pt.x) + offset;
    histogram[row] += pt.weight;
    total += pt.weight;
  }
  let score = 0;
  let maximum = 0;
  for (let i = 0; i < histogram.length; i += 1) {
    const value = histogram[i];
    score += value * value;
    if (value > maximum) maximum = value;
  }
  let lineCount = 0;
  const lineThreshold = maximum * 0.3;
  for (let index = 1; index < histogram.length - 1; index += 1) {
    const value = histogram[index];
    if (
      value > 0 &&
      value >= lineThreshold &&
      value > histogram[index - 1] &&
      value >= histogram[index + 1]
    ) {
      lineCount += 1;
    }
  }
  return { score: total ? score / total : 0, lineCount };
}

/**
 * Pure-TS projection profile skew estimator for low-memory / compatibility paths.
 */
export function analyzeSkewLowMemory(
  imageData: ImageData,
  options: { maxAngle?: number; angleStep?: number } = {},
): SkewAnalysis {
  const { width, height, data } = imageData;
  const maxAngle = options.maxAngle || DEFAULT_MAX_ANGLE;
  const angleStep = options.angleStep || DEFAULT_ANGLE_STEP;
  const sampleStep = Math.max(1, Math.ceil(Math.max(width, height) / 768));
  const sampledGray: number[] = [];
  for (let y = 0; y < height; y += sampleStep * 4) {
    for (let x = 0; x < width; x += sampleStep * 4) {
      sampledGray.push(luminance(data, (y * width + x) * 4));
    }
  }
  const darkThreshold = Math.min(210, percentile(sampledGray, 0.45) + 35);
  const points: { x: number; y: number; weight: number }[] = [];
  for (let y = sampleStep; y < height - sampleStep; y += sampleStep) {
    for (let x = sampleStep; x < width - sampleStep; x += sampleStep) {
      const index = (y * width + x) * 4;
      const gray = luminance(data, index);
      if (gray >= darkThreshold) continue;
      const above = luminance(data, ((y - sampleStep) * width + x) * 4);
      const below = luminance(data, ((y + sampleStep) * width + x) * 4);
      const verticalEdge = Math.max(above, below) - gray;
      if (verticalEdge < 18) continue;
      points.push({ x, y, weight: Math.min(255, darkThreshold - gray + verticalEdge) });
    }
  }
  if (points.length < 80) {
    return {
      angle: 0,
      lineCount: 0,
      confidence: 0,
      mad: null,
      angleSource: "none",
      reasonCode: "INSUFFICIENT_EDGE_POINTS",
      lowMemoryMode: true,
    };
  }

  const candidates: { angle: number; score: number; lineCount: number }[] = [];
  for (let angle = -maxAngle; angle <= maxAngle + 1e-6; angle += angleStep) {
    candidates.push({ angle, ...projectionScore(points, width, height, angle) });
  }
  candidates.sort((left, right) => right.score - left.score);
  const best = candidates[0];
  const baselineScores = candidates.map((item) => item.score);
  baselineScores.sort((left, right) => left - right);
  const baseline = baselineScores[Math.floor(baselineScores.length / 2)] || best.score;
  const contrast = best.score ? Math.max(0, (best.score - baseline) / best.score) : 0;
  const confidence = Math.min(1, contrast / 0.32);
  const roundedAngle = Math.round(best.angle * 1000) / 1000;
  const roundedConfidence = Math.round(confidence * 1000) / 1000;
  let reasonCode = "LOW_CONFIDENCE";
  if (Math.abs(roundedAngle) < 0.3) reasonCode = "ANGLE_BELOW_MIN";
  else if (best.lineCount < 8) reasonCode = "INSUFFICIENT_LINES";
  else if (roundedConfidence >= 0.65) reasonCode = "SMALL_ANGLE_CANDIDATE";
  return {
    angle: roundedAngle,
    lineCount: best.lineCount,
    confidence: roundedConfidence,
    mad: null,
    angleSource: "small_angle",
    reasonCode,
    edgePointCount: points.length,
    lowMemoryMode: true,
  };
}

/** OpenCV WASM Canny + HoughLinesP skew analysis (supports adaptive thresholds on normalized previews). */
export function analyzeSkewOpenCv(cv: OpenCv, source: Mat, adaptive = false): SkewAnalysis {
  const gray = new cv.Mat();
  const blurred = new cv.Mat();
  const edges = new cv.Mat();
  const detected = new cv.Mat();
  try {
    cv.cvtColor(source, gray, cv.COLOR_RGBA2GRAY);
    cv.GaussianBlur(gray, blurred, new cv.Size(3, 3), 0, 0, cv.BORDER_DEFAULT);

    let lowThreshold = 50;
    let highThreshold = 150;
    let houghThreshold = 75;
    if (adaptive) {
      const gData = blurred.data;
      const sample: number[] = [];
      const stride = Math.max(4, Math.floor(gData.length / 2000));
      for (let i = 0; i < gData.length; i += stride) sample.push(gData[i]);
      sample.sort((a, b) => a - b);
      const med = sample[sample.length >> 1] || 128;
      lowThreshold = Math.max(18, Math.min(48, Math.round(med * 0.35)));
      highThreshold = Math.max(68, Math.min(140, Math.round(med * 0.95)));
      houghThreshold = 55;
    }

    cv.Canny(blurred, edges, lowThreshold, highThreshold, 3, false);
    const minimumLineLength = Math.max(8, Math.floor(Math.min(source.cols, source.rows) * 0.15));
    cv.HoughLinesP(edges, detected, 1, Math.PI / 360, houghThreshold, minimumLineLength, 19);
    const lines = [];
    for (let index = 0; index + 3 < detected.data32S.length; index += 4) {
      const x1 = detected.data32S[index];
      const y1 = detected.data32S[index + 1];
      const x2 = detected.data32S[index + 2];
      const y2 = detected.data32S[index + 3];
      const dx = x2 - x1;
      const dy = y2 - y1;
      const length = Math.sqrt(dx * dx + dy * dy);
      const angle = (Math.atan2(dy, dx) * 180) / Math.PI;
      const residual = ((((angle + 45) % 90) + 90) % 90) - 45;
      lines.push({
        length,
        residual,
        accepted: length >= minimumLineLength && Math.abs(residual) <= 10,
      });
    }
    return selectSkewResult(lines);
  } finally {
    gray.delete();
    blurred.delete();
    edges.delete();
    detected.delete();
  }
}

export function rotateBoundOpenCv(cv: OpenCv, source: Mat, angle: number): Mat {
  const center = new cv.Point(source.cols / 2, source.rows / 2);
  const matrix = cv.getRotationMatrix2D(center, angle, 1);
  const radians = (angle * Math.PI) / 180;
  const cosine = Math.abs(Math.cos(radians));
  const sine = Math.abs(Math.sin(radians));
  const width = Math.ceil(source.rows * sine + source.cols * cosine);
  const height = Math.ceil(source.rows * cosine + source.cols * sine);
  matrix.doublePtr(0, 2)[0] += width / 2 - center.x;
  matrix.doublePtr(1, 2)[0] += height / 2 - center.y;
  const target = new cv.Mat();
  cv.warpAffine(
    source,
    target,
    matrix,
    new cv.Size(width, height),
    cv.INTER_LINEAR,
    cv.BORDER_CONSTANT,
    new cv.Scalar(255, 255, 255, 255),
  );
  matrix.delete();
  return target;
}

/** Compare the fallback rotation with the original horizontal projection of ink. */
export function improvesAlignment(surface: CanvasSurface, angle: number): boolean {
  const scale = Math.min(1, 900 / Math.max(surface.width, surface.height));
  const w = Math.round(surface.width * scale);
  const h = Math.round(surface.height * scale);
  if (w < 40 || h < 40) return false;
  const sample = createSurface(w, h);
  const ctx = getContext2d(sample, true);
  ctx.drawImage(surface, 0, 0, w, h);
  const data = ctx.getImageData(0, 0, w, h).data;
  releaseSurface(sample);

  const slope = Math.tan((angle * Math.PI) / 180);
  if (!Number.isFinite(slope) || Math.abs(slope) > 1) return false;
  const rows = new Uint32Array(h + 2 * w);
  const tilted = new Uint32Array(rows.length);
  const yStart = Math.floor(h * 0.08);
  const yEnd = Math.floor(h * 0.92);
  const xStart = Math.floor(w * 0.08);
  const xEnd = Math.floor(w * 0.92);
  for (let y = yStart; y < yEnd; y += 1) {
    for (let x = xStart; x < xEnd; x += 1) {
      const i = (y * w + x) * 4 + 1;
      if (Math.max(data[i - 3 * w * 4], data[i + 3 * w * 4]) - data[i] < 35) continue;
      rows[y + w] += 1;
      tilted[y + w - Math.round((x - w / 2) * slope)] += 1;
    }
  }
  let before = 0;
  let after = 0;
  for (let i = 0; i < rows.length; i += 1) {
    before += rows[i] * rows[i];
    after += tilted[i] * tilted[i];
  }
  return after > before * 1.015;
}
