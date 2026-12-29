import { roundTo } from "../../core/pixel.js";
import type { OrientationPrediction, Point2D } from "../types.js";

const SMALL_ANGLE_CONFIDENCE = 0.65;
const SMALL_ANGLE_MIN_LINES = 8;
const LARGE_ANGLE_MIN = 10;
const LARGE_ANGLE_MAX = 30;
const LARGE_ANGLE_MIN_LINES = 20;
const LARGE_ANGLE_MIN_CONFIDENCE = 0.9;
const LARGE_ANGLE_CLUSTER_TOLERANCE = 2;
const LARGE_ANGLE_MAX_MAD = 1;
const LARGE_ANGLE_MIN_WEIGHT_RATIO = 0.75;

export interface SkewLine {
  residual: number;
  length: number;
  accepted?: boolean;
}

export interface SkewAnalysis {
  angle: number;
  lineCount: number;
  confidence: number;
  mad: number | null;
  angleSource: string;
  reasonCode: string;
  candidateAngle?: number | null;
  candidateLineCount?: number;
  candidateMad?: number | null;
  candidateWeightRatio?: number;
  smallAngleLineCount?: number;
  rawLineCount?: number;
  edgePointCount?: number;
  lowMemoryMode?: boolean;
}

export type ProjectiveMatrix = [number, number, number, number, number, number, number, number];

const round = roundTo;

export function cross(a: Point2D, b: Point2D, c: Point2D): number {
  return (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
}

export function quadArea(points: readonly Point2D[]): number {
  let acc = 0;
  for (let i = 0; i < 4; i += 1) {
    const j = (i + 1) % 4;
    acc += points[i][0] * points[j][1] - points[j][0] * points[i][1];
  }
  return acc / 2;
}

export function isValidQuad(points: readonly Point2D[]): boolean {
  for (let i = 0; i < 4; i += 1) {
    if (cross(points[i], points[(i + 1) % 4], points[(i + 2) % 4]) <= 1) return false;
  }
  return quadArea(points) > 100;
}

export function orderQuadClockwise(pts: Point2D[], normalized = false): Point2D[] | null {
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

export function distance(a: Point2D, b: Point2D): number {
  const dx = a[0] - b[0];
  const dy = a[1] - b[1];
  return Math.sqrt(dx * dx + dy * dy);
}

/** Unit square -> source quadrilateral projective mapping. */
export function projectiveMatrix(points: readonly Point2D[]): ProjectiveMatrix {
  const x0 = points[0][0];
  const y0 = points[0][1];
  const x1 = points[1][0];
  const y1 = points[1][1];
  const x2 = points[2][0];
  const y2 = points[2][1];
  const x3 = points[3][0];
  const y3 = points[3][1];
  const dx1 = x1 - x2;
  const dx2 = x3 - x2;
  const dx3 = x0 - x1 + x2 - x3;
  const dy1 = y1 - y2;
  const dy2 = y3 - y2;
  const dy3 = y0 - y1 + y2 - y3;
  const den = dx1 * dy2 - dx2 * dy1;
  let g = 0;
  let h = 0;
  if (Math.abs(dx3) + Math.abs(dy3) > 1e-8) {
    if (Math.abs(den) < 1e-8) throw new Error("四角退化");
    g = (dx3 * dy2 - dx2 * dy3) / den;
    h = (dx1 * dy3 - dx3 * dy1) / den;
  }
  return [x1 - x0 + g * x1, x3 - x0 + h * x3, x0, y1 - y0 + g * y1, y3 - y0 + h * y3, y0, g, h];
}

export function forwardProject(m: ProjectiveMatrix, u: number, v: number): Point2D {
  const z = 1 + m[6] * u + m[7] * v;
  return [(m[0] * u + m[1] * v + m[2]) / z, (m[3] * u + m[4] * v + m[5]) / z];
}

export function inverseProject(
  m: ProjectiveMatrix,
  p: readonly [number, number, ...unknown[]],
): Point2D | null {
  const x = p[0];
  const y = p[1];
  const a = m[0] - x * m[6];
  const b = m[1] - x * m[7];
  const c = m[3] - y * m[6];
  const d = m[4] - y * m[7];
  const det = a * d - b * c;
  if (Math.abs(det) < 1e-7) return null;
  return [((x - m[2]) * d - b * (y - m[5])) / det, (a * (y - m[5]) - c * (x - m[2])) / det];
}

export function quadDimensions(points: readonly Point2D[]): [number, number] {
  return [
    Math.max(distance(points[0], points[1]), distance(points[3], points[2])),
    Math.max(distance(points[0], points[3]), distance(points[1], points[2])),
  ];
}

export function weightedMedian(values: readonly number[], weights: readonly number[]): number {
  if (!values.length || values.length !== weights.length) return 0;
  const pairs = values.map((value, index) => ({ value, weight: weights[index] }));
  pairs.sort((left, right) => left.value - right.value);
  const cutoff = weights.reduce((sum, value) => sum + value, 0) / 2;
  let cumulative = 0;
  for (const pair of pairs) {
    cumulative += pair.weight;
    if (cumulative >= cutoff) return pair.value;
  }
  return pairs[pairs.length - 1].value;
}

function summarizeLines(lines: readonly SkewLine[], angleSource: string) {
  if (lines.length < 3) {
    return { angle: 0, lineCount: lines.length, confidence: 0, mad: null, angleSource: "none" };
  }
  const angles = lines.map((line) => line.residual);
  const weights = lines.map((line) => line.length);
  const skew = weightedMedian(angles, weights);
  const mad = weightedMedian(
    angles.map((angle) => Math.abs(angle - skew)),
    weights,
  );
  const lineScore = Math.min(angles.length / 12, 1);
  const consistencyScore = Math.max(0, 1 - mad / 3);
  return {
    angle: round(skew),
    lineCount: lines.length,
    confidence: round(lineScore * (0.4 + consistencyScore * 0.6)),
    mad: round(mad),
    angleSource,
  };
}

function largeAngleCandidate(lines: readonly SkewLine[]) {
  const emptyMetrics = {
    candidateAngle: null as number | null,
    candidateLineCount: 0,
    candidateMad: null as number | null,
    candidateWeightRatio: 0,
  };
  const eligible = lines.filter(
    (line) =>
      Math.abs(line.residual) > LARGE_ANGLE_MIN && Math.abs(line.residual) <= LARGE_ANGLE_MAX,
  );
  if (eligible.length < 3 || !lines.length) return { result: null, metrics: emptyMetrics };

  const binCount = Math.round((LARGE_ANGLE_MAX * 2) / 0.5);
  const histogram = new Float64Array(binCount);
  for (const line of eligible) {
    const index = Math.max(
      0,
      Math.min(binCount - 1, Math.floor((line.residual + LARGE_ANGLE_MAX) / 0.5)),
    );
    histogram[index] += line.length;
  }
  let peak = 0;
  for (let i = 1; i < binCount; i += 1) {
    if (histogram[i] > histogram[peak]) peak = i;
  }
  const peakCenter = -LARGE_ANGLE_MAX + (peak + 0.5) * 0.5;
  let cluster = eligible.filter(
    (line) => Math.abs(line.residual - peakCenter) <= LARGE_ANGLE_CLUSTER_TOLERANCE,
  );
  if (cluster.length < 3) return { result: null, metrics: emptyMetrics };

  let candidate = weightedMedian(
    cluster.map((line) => line.residual),
    cluster.map((line) => line.length),
  );
  cluster = eligible.filter(
    (line) => Math.abs(line.residual - candidate) <= LARGE_ANGLE_CLUSTER_TOLERANCE,
  );
  candidate = weightedMedian(
    cluster.map((line) => line.residual),
    cluster.map((line) => line.length),
  );
  const clusterWeights = cluster.map((line) => line.length);
  const mad = weightedMedian(
    cluster.map((line) => Math.abs(line.residual - candidate)),
    clusterWeights,
  );
  const allWeight = lines.reduce((sum, line) => sum + line.length, 0);
  const weightRatio = allWeight
    ? clusterWeights.reduce((sum, value) => sum + value, 0) / allWeight
    : 0;
  const lineScore = Math.min(cluster.length / 30, 1);
  const consistencyScore = Math.max(0, 1 - mad / 2);
  const confidence = 0.25 * lineScore + 0.35 * consistencyScore + 0.4 * weightRatio;
  const metrics = {
    candidateAngle: round(candidate),
    candidateLineCount: cluster.length,
    candidateMad: round(mad),
    candidateWeightRatio: round(weightRatio, 4),
  };
  const qualifies =
    cluster.length >= LARGE_ANGLE_MIN_LINES &&
    mad <= LARGE_ANGLE_MAX_MAD &&
    weightRatio >= LARGE_ANGLE_MIN_WEIGHT_RATIO &&
    confidence >= LARGE_ANGLE_MIN_CONFIDENCE;
  if (!qualifies) return { result: null, metrics };
  return {
    result: {
      angle: round(candidate),
      lineCount: cluster.length,
      confidence: round(confidence),
      mad: round(mad),
      angleSource: "large_angle_fallback",
    },
    metrics,
  };
}

export function selectSkewResult(lines: readonly SkewLine[]): SkewAnalysis {
  const smallLines = lines.filter((line) => line.accepted);
  const small = summarizeLines(smallLines, "small_angle");
  const smallReliable =
    small.lineCount >= SMALL_ANGLE_MIN_LINES && small.confidence >= SMALL_ANGLE_CONFIDENCE;
  const fallback = smallReliable
    ? {
        result: null,
        metrics: {
          candidateAngle: null,
          candidateLineCount: 0,
          candidateMad: null,
          candidateWeightRatio: 0,
        },
      }
    : largeAngleCandidate(lines);
  const result = fallback.result || small;
  let reasonCode: string;
  if (fallback.result) reasonCode = "LARGE_ANGLE_CANDIDATE";
  else if (!lines.length) reasonCode = "NO_LINES";
  else if (small.lineCount < SMALL_ANGLE_MIN_LINES) reasonCode = "INSUFFICIENT_LINES";
  else if (small.confidence < SMALL_ANGLE_CONFIDENCE) reasonCode = "LOW_CONFIDENCE";
  else if (Math.abs(small.angle) < 0.3) reasonCode = "ANGLE_BELOW_MIN";
  else reasonCode = "SMALL_ANGLE_CANDIDATE";
  return {
    ...result,
    ...fallback.metrics,
    reasonCode,
    smallAngleLineCount: smallLines.length,
    rawLineCount: lines.length,
  };
}

function asProbabilities(values: ArrayLike<number>): number[] {
  const row: number[] = [];
  for (let i = 0; i < values.length; i += 1) {
    row.push(Number(values[i]));
  }
  const total = row.reduce((sum, value) => sum + value, 0);
  const alreadyProbabilities =
    row.every((value) => Number.isFinite(value) && value >= -1e-6 && value <= 1 + 1e-6) &&
    Math.abs(total - 1) <= 1e-3;
  if (alreadyProbabilities) {
    return row.map((value) => Math.max(0, Math.min(1, value)) / total);
  }
  const maximum = Math.max(...row);
  const exponentials = row.map((value) => Math.exp(value - maximum));
  const denominator = exponentials.reduce((sum, value) => sum + value, 0);
  return exponentials.map((value) => value / denominator);
}

export function aggregateOrientation(
  viewOutputs: readonly ArrayLike<number>[],
): OrientationPrediction {
  const labels = [0, 90, 180, 270];
  const viewProbabilities = viewOutputs.map(asProbabilities);
  const scores = labels.map(
    (_, baseIndex) =>
      viewProbabilities.reduce((sum, row, turn) => sum + row[(baseIndex + turn) % 4], 0) /
      viewProbabilities.length,
  );
  const total = scores.reduce((sum, value) => sum + value, 0);
  const probabilities = scores.map((value) => value / total);
  const winningIndex = probabilities.indexOf(Math.max(...probabilities));
  const orientation = labels[winningIndex];
  const viewOrientations = viewProbabilities.map((row) => labels[row.indexOf(Math.max(...row))]);
  const aligned = viewOrientations.map((winner, turn) => (winner - turn * 90 + 360) % 360);
  const ordered = [...probabilities];
  ordered.sort((left, right) => left - right);
  return {
    orientation,
    confidence: probabilities[winningIndex],
    probabilities,
    margin: ordered[ordered.length - 1] - ordered[ordered.length - 2],
    consistency: aligned.filter((value) => value === orientation).length / aligned.length,
    viewOrientations,
  };
}

export function shouldCorrectSkew(
  analysis: Pick<SkewAnalysis, "angle" | "lineCount" | "confidence" | "angleSource">,
  largeAngleVerified = false,
): boolean {
  if (analysis.angleSource === "large_angle_fallback") {
    return (
      largeAngleVerified &&
      analysis.confidence >= LARGE_ANGLE_MIN_CONFIDENCE &&
      analysis.lineCount >= LARGE_ANGLE_MIN_LINES &&
      Math.abs(analysis.angle) > LARGE_ANGLE_MIN &&
      Math.abs(analysis.angle) <= LARGE_ANGLE_MAX
    );
  }
  return (
    analysis.confidence >= SMALL_ANGLE_CONFIDENCE &&
    analysis.lineCount >= SMALL_ANGLE_MIN_LINES &&
    Math.abs(analysis.angle) >= 0.3 &&
    Math.abs(analysis.angle) <= 10
  );
}

/**
 * Largest axis-aligned inner rectangle preserved inside a rotated rectangle without adding white corners.
 */
export function largestInnerRectangle(
  width: number,
  height: number,
  angleDegrees: number,
): { width: number; height: number } {
  const normalized = ((angleDegrees % 180) + 180) % 180;
  if (Math.abs(normalized) < 1e-4 || Math.abs(normalized - 180) < 1e-4) {
    return { width, height };
  }
  if (Math.abs(normalized - 90) < 1e-4) {
    return { width: height, height: width };
  }
  const radians = (Math.min(normalized, 180 - normalized) * Math.PI) / 180;
  const sinA = Math.abs(Math.sin(radians));
  const cosA = Math.abs(Math.cos(radians));
  const longSide = Math.max(width, height);
  const shortSide = Math.min(width, height);
  let innerWidth: number;
  let innerHeight: number;
  if (shortSide <= 2 * sinA * cosA * longSide || Math.abs(sinA - cosA) < 1e-8) {
    const half = 0.5 * shortSide;
    innerWidth = width >= height ? half / sinA : half / cosA;
    innerHeight = width >= height ? half / cosA : half / sinA;
  } else {
    const cos2A = cosA * cosA - sinA * sinA;
    innerWidth = (width * cosA - height * sinA) / cos2A;
    innerHeight = (height * cosA - width * sinA) / cos2A;
  }
  const safetyInset = Math.max(2, Math.min(8, Math.ceil(shortSide * 0.0015)));
  return {
    width: Math.max(1, Math.floor(innerWidth) - safetyInset * 2),
    height: Math.max(1, Math.floor(innerHeight) - safetyInset * 2),
  };
}
