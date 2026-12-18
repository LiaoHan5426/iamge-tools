const SMALL_ANGLE_CONFIDENCE = 0.65;
const SMALL_ANGLE_MIN_LINES = 8;
const LARGE_ANGLE_MIN = 10;
const LARGE_ANGLE_MAX = 30;
const LARGE_ANGLE_MIN_LINES = 20;
const LARGE_ANGLE_MIN_CONFIDENCE = 0.9;
const LARGE_ANGLE_CLUSTER_TOLERANCE = 2;
const LARGE_ANGLE_MAX_MAD = 1;
const LARGE_ANGLE_MIN_WEIGHT_RATIO = 0.75;

interface SkewLine {
  residual: number;
  length: number;
  accepted?: boolean;
}

interface SkewAnalysis {
  angle: number;
  lineCount: number;
  confidence: number;
  angleSource?: string;
}

function round(value: number, digits = 3) {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

export function weightedMedian(values: readonly number[], weights: readonly number[]) {
  if (!values.length || values.length !== weights.length) return 0;
  const pairs = values
    .map((value, index) => ({ value, weight: weights[index] }))
    .sort((left, right) => left.value - right.value);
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
    candidateAngle: null,
    candidateLineCount: 0,
    candidateMad: null,
    candidateWeightRatio: 0,
  };
  const eligible = lines.filter(
    (line) =>
      Math.abs(line.residual) > LARGE_ANGLE_MIN && Math.abs(line.residual) <= LARGE_ANGLE_MAX,
  );
  if (eligible.length < 3 || !lines.length) return { result: null, metrics: emptyMetrics };

  const binCount = Math.round((LARGE_ANGLE_MAX * 2) / 0.5);
  const histogram = Array.from({ length: binCount }, () => 0);
  eligible.forEach((line) => {
    const index = Math.max(
      0,
      Math.min(binCount - 1, Math.floor((line.residual + LARGE_ANGLE_MAX) / 0.5)),
    );
    histogram[index] += line.length;
  });
  let peak = 0;
  histogram.forEach((weight, index) => {
    if (weight > histogram[peak]) peak = index;
  });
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

export function selectSkewResult(lines: readonly SkewLine[]) {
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

function asProbabilities(values: ArrayLike<number>) {
  const row = Array.from(values, Number);
  const total = row.reduce((sum, value) => sum + value, 0);
  const alreadyProbabilities =
    row.every((value) => Number.isFinite(value) && value >= -1e-6 && value <= 1 + 1e-6) &&
    Math.abs(total - 1) <= 1e-3;
  if (alreadyProbabilities) return row.map((value) => Math.max(0, Math.min(1, value)) / total);
  const maximum = Math.max(...row);
  const exponentials = row.map((value) => Math.exp(value - maximum));
  const denominator = exponentials.reduce((sum, value) => sum + value, 0);
  return exponentials.map((value) => value / denominator);
}

export function aggregateOrientation(viewOutputs: readonly ArrayLike<number>[]) {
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
  const ordered = [...probabilities].sort((left, right) => left - right);
  return {
    orientation,
    confidence: probabilities[winningIndex],
    probabilities,
    margin: ordered[ordered.length - 1] - ordered[ordered.length - 2],
    consistency: aligned.filter((value) => value === orientation).length / aligned.length,
    viewOrientations,
  };
}

export function shouldCorrectSkew(analysis: SkewAnalysis, largeAngleVerified = false) {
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
