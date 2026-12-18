const DEFAULT_MAX_ANGLE = 10;
const DEFAULT_ANGLE_STEP = 0.25;

function luminance(data: Uint8ClampedArray, index: number) {
  return (data[index] * 77 + data[index + 1] * 150 + data[index + 2] * 29) >> 8;
}

function percentile(values: number[], ratio: number) {
  if (!values.length) return 255;
  values.sort((left, right) => left - right);
  return values[Math.min(values.length - 1, Math.floor(values.length * ratio))];
}

function projectionScore(
  points: { x: number; y: number; weight: number }[],
  width: number,
  height: number,
  angle: number,
) {
  const tangent = Math.tan((angle * Math.PI) / 180);
  const offset = Math.ceil(Math.abs(tangent) * width) + 2;
  const histogram = new Float64Array(height + offset * 2 + 4);
  let total = 0;
  points.forEach(({ x, y, weight }) => {
    const row = Math.round(y - tangent * x) + offset;
    histogram[row] += weight;
    total += weight;
  });
  let score = 0;
  let maximum = 0;
  histogram.forEach((value) => {
    score += value * value;
    maximum = Math.max(maximum, value);
  });
  let lineCount = 0;
  const lineThreshold = maximum * 0.3;
  for (let index = 1; index < histogram.length - 1; index += 1) {
    if (
      histogram[index] > 0 &&
      histogram[index] >= lineThreshold &&
      histogram[index] > histogram[index - 1] &&
      histogram[index] >= histogram[index + 1]
    )
      lineCount += 1;
  }
  return { score: total ? score / total : 0, lineCount };
}

/**
 * 32 位浏览器兼容路径：用投影轮廓估计文档文字行的小角度倾斜，避免加载 OpenCV WASM。
 * 只接受高置信度的 ±10° 结果；更大的几何旋转交由人工处理，防止轻量算法误转。
 */
export function analyzeSkewLowMemory(
  imageData: ImageData,
  options: { maxAngle?: number; angleStep?: number } = {},
) {
  const { width, height, data } = imageData;
  const maxAngle = options.maxAngle || DEFAULT_MAX_ANGLE;
  const angleStep = options.angleStep || DEFAULT_ANGLE_STEP;
  // 768 像素预览若隔点采样，会漏掉高拍仪表格中仅 1 像素宽的长横线，导致明显倾斜被误判为 0°。
  const sampleStep = Math.max(1, Math.ceil(Math.max(width, height) / 768));
  const sampledGray = [];
  for (let y = 0; y < height; y += sampleStep * 4) {
    for (let x = 0; x < width; x += sampleStep * 4) {
      sampledGray.push(luminance(data, (y * width + x) * 4));
    }
  }
  const darkThreshold = Math.min(210, percentile(sampledGray, 0.45) + 35);
  const points = [];
  for (let y = sampleStep; y < height - sampleStep; y += sampleStep) {
    for (let x = sampleStep; x < width - sampleStep; x += sampleStep) {
      const index = (y * width + x) * 4;
      const gray = luminance(data, index);
      if (gray >= darkThreshold) continue;
      const above = luminance(data, ((y - sampleStep) * width + x) * 4);
      const below = luminance(data, ((y + sampleStep) * width + x) * 4);
      // 细横线中心的上下像素可能同样亮，需与当前暗像素比较。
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

  const candidates = [];
  for (let angle = -maxAngle; angle <= maxAngle + 1e-6; angle += angleStep) {
    candidates.push({ angle, ...projectionScore(points, width, height, angle) });
  }
  candidates.sort((left, right) => right.score - left.score);
  const best = candidates[0];
  const baselineScores = candidates.map((item) => item.score).sort((left, right) => left - right);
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
