import type { CV as OpenCv, Mat } from "@techstark/opencv-js";
import {
  createSurface,
  getContext2d,
  getImageDimensions,
  releaseSurface,
} from "../../core/surface.js";
import type { ImageSource } from "../../core/types.js";
import type { Point2D } from "../types.js";
import { isValidQuad, quadArea } from "./math.js";

export interface DetectedPaperQuad {
  points: Point2D[];
  name: string;
  confidence?: number;
  fromNeuralSegmentation?: boolean;
}

/** Order 4 arbitrary corner points clockwise starting from top-left: [TL, TR, BR, BL]. */
function orderQuadClockwise(pts: Point2D[]): Point2D[] | null {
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
  const indices = new Set([tl, tr, br, bl]);
  if (indices.size !== 4) return null;
  const ordered: Point2D[] = [pts[tl], pts[tr], pts[br], pts[bl]];
  return isValidQuad(ordered) ? ordered : null;
}

/** Extract the best convex 4-corner polygon from a binary edge or foreground mask. */
function extractQuadsFromMask(
  cv: OpenCv,
  mask: Mat,
  w: number,
  h: number,
  name: string,
): DetectedPaperQuad[] {
  const contours = new cv.MatVector();
  const hierarchy = new cv.Mat();
  const results: DetectedPaperQuad[] = [];
  const totalArea = w * h;

  try {
    cv.findContours(mask, contours, hierarchy, cv.RETR_EXTERNAL, cv.CHAIN_APPROX_SIMPLE);
    const ranked: { index: number; area: number }[] = [];
    for (let i = 0; i < contours.size(); i += 1) {
      const cnt = contours.get(i);
      const area = cv.contourArea(cnt);
      cnt.delete();
      if (area >= totalArea * 0.16 && area <= totalArea * 0.96) {
        ranked.push({ index: i, area });
      }
    }
    ranked.sort((a, b) => b.area - a.area);

    for (let k = 0; k < Math.min(3, ranked.length); k += 1) {
      const cnt = contours.get(ranked[k].index);
      const hull = new cv.Mat();
      const approx = new cv.Mat();
      try {
        cv.convexHull(cnt, hull, false, true);
        const peri = cv.arcLength(hull, true);
        if (peri < Math.min(w, h) * 1.2) continue;

        let quadPts: Point2D[] | null = null;
        for (const epsFactor of [0.02, 0.03, 0.045, 0.06]) {
          cv.approxPolyDP(hull, approx, epsFactor * peri, true);
          if (approx.rows === 4) {
            const raw: Point2D[] = [];
            for (let r = 0; r < 4; r += 1) {
              raw.push([approx.data32S[r * 2], approx.data32S[r * 2 + 1]]);
            }
            const ordered = orderQuadClockwise(raw);
            if (ordered) {
              const qArea = quadArea(ordered);
              const hullArea = cv.contourArea(hull);
              if (
                qArea >= totalArea * 0.16 &&
                qArea <= totalArea * 0.95 &&
                hullArea > 0 &&
                qArea / hullArea >= 0.78 &&
                qArea / hullArea <= 1.22
              ) {
                quadPts = ordered;
                break;
              }
            }
          }
        }
        if (quadPts) {
          results.push({ points: quadPts, name });
          break;
        }
      } finally {
        cnt.delete();
        hull.delete();
        approx.delete();
      }
    }
  } finally {
    contours.delete();
    hierarchy.delete();
  }
  return results;
}

/**
 * General-purpose OpenCV 5.0 document contour detector for phone-captured documents on arbitrary
 * backgrounds (wood tables, gray/colored desks, dark beds).
 *
 * Combines two complementary cues:
 * 1. Multi-channel LAB morphological-close + adaptive Canny edge contour.
 * 2. Outer-border LAB color-distance foreground segmentation.
 *
 * Returned quads are normalized to [0..1] coordinates so `scanDocument()` can score them under
 * the exact same ink-retention, red-stamp, and structural-gain safety rails.
 */
export function detectDocumentContourQuadsOpenCv(
  cv: OpenCv,
  source: ImageSource,
): DetectedPaperQuad[] {
  if (
    typeof cv.findContours !== "function" ||
    typeof cv.approxPolyDP !== "function" ||
    typeof cv.convexHull !== "function" ||
    typeof cv.cvtColor !== "function"
  ) {
    return [];
  }

  const { width: srcW, height: srcH } = getImageDimensions(source);
  const scale = Math.min(1, 440 / Math.max(srcW, srcH));
  const w = Math.max(32, Math.round(srcW * scale));
  const h = Math.max(32, Math.round(srcH * scale));

  const surface = createSurface(w, h);
  const ctx = getContext2d(surface, true);
  ctx.drawImage(source, 0, 0, w, h);
  const imgData = ctx.getImageData(0, 0, w, h);
  releaseSurface(surface);

  const rgba = cv.matFromImageData(imgData);
  const rgb = new cv.Mat();
  const lab = new cv.Mat();
  const labChannels = new cv.MatVector();
  const closedL = new cv.Mat();
  const edgeAccum = cv.Mat.zeros(h, w, cv.CV_8UC1);
  const edgeTmp = new cv.Mat();
  const edgeDilated = new cv.Mat();
  const fgMask = new cv.Mat(h, w, cv.CV_8UC1);
  const fgClean = new cv.Mat();
  const closeKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(11, 11));
  const dilateKernel = cv.getStructuringElement(cv.MORPH_RECT, new cv.Size(5, 5));
  const fgKernel = cv.getStructuringElement(cv.MORPH_ELLIPSE, new cv.Size(9, 9));

  const rawQuads: DetectedPaperQuad[] = [];

  try {
    cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
    cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
    cv.split(lab, labChannels);

    // Cue 1: Multi-channel LAB edge contour (closing removes inner text so outer sheet contour dominates)
    for (let ch = 0; ch < 3; ch += 1) {
      const channel = labChannels.get(ch);
      try {
        cv.morphologyEx(channel, closedL, cv.MORPH_CLOSE, closeKernel);
        cv.GaussianBlur(closedL, closedL, new cv.Size(5, 5), 0, 0, cv.BORDER_DEFAULT);
        const lowT = ch === 0 ? 35 : 22;
        const highT = ch === 0 ? 110 : 68;
        cv.Canny(closedL, edgeTmp, lowT, highT, 3, false);
        cv.max(edgeAccum, edgeTmp, edgeAccum);
      } finally {
        channel.delete();
      }
    }
    cv.dilate(edgeAccum, edgeDilated, dilateKernel);
    rawQuads.push(...extractQuadsFromMask(cv, edgeDilated, w, h, "OpenCV 多通道轮廓"));

    // Cue 2: Border-background LAB color-distance foreground segmentation (handles light wood/colored desks)
    const labData = lab.data;
    const borderL: number[] = [];
    const borderA: number[] = [];
    const borderB: number[] = [];
    const rim = Math.max(3, Math.round(Math.min(w, h) * 0.03));

    for (let y = 0; y < h; y += 2) {
      for (let x = 0; x < w; x += 2) {
        if (x >= rim && x < w - rim && y >= rim && y < h - rim) continue;
        const idx = (y * w + x) * 3;
        borderL.push(labData[idx]);
        borderA.push(labData[idx + 1]);
        borderB.push(labData[idx + 2]);
      }
    }

    if (borderL.length >= 20) {
      borderL.sort((a, b) => a - b);
      borderA.sort((a, b) => a - b);
      borderB.sort((a, b) => a - b);
      const medL = borderL[borderL.length >> 1];
      const medA = borderA[borderA.length >> 1];
      const medB = borderB[borderB.length >> 1];

      // Measure border uniformity; only segment by border color when the border itself is reasonably coherent
      const spreadL =
        borderL[Math.floor(borderL.length * 0.85)] - borderL[Math.floor(borderL.length * 0.15)];
      const spreadA =
        borderA[Math.floor(borderA.length * 0.85)] - borderA[Math.floor(borderA.length * 0.15)];
      const spreadB =
        borderB[Math.floor(borderB.length * 0.85)] - borderB[Math.floor(borderB.length * 0.15)];

      if (spreadL < 65 && spreadA < 35 && spreadB < 35) {
        const threshold = Math.max(
          22,
          Math.min(48, Math.round(spreadL * 0.55 + (spreadA + spreadB) * 0.4 + 16)),
        );
        const fgData = fgMask.data;
        const total = w * h;
        for (let i = 0; i < total; i += 1) {
          const j = i * 3;
          const dL = labData[j] - medL;
          const dA = (labData[j + 1] - medA) * 1.4;
          const dB = (labData[j + 2] - medB) * 1.4;
          const dist = Math.sqrt(dL * dL + dA * dA + dB * dB);
          fgData[i] = dist >= threshold ? 255 : 0;
        }
        cv.morphologyEx(fgMask, fgClean, cv.MORPH_CLOSE, fgKernel);
        cv.morphologyEx(fgClean, fgClean, cv.MORPH_OPEN, dilateKernel);
        rawQuads.push(...extractQuadsFromMask(cv, fgClean, w, h, "OpenCV 背景色距前景"));
      }
    }
  } catch {
    return [];
  } finally {
    closeKernel.delete();
    dilateKernel.delete();
    fgKernel.delete();
    rgba.delete();
    rgb.delete();
    lab.delete();
    labChannels.delete();
    closedL.delete();
    edgeAccum.delete();
    edgeTmp.delete();
    edgeDilated.delete();
    fgMask.delete();
    fgClean.delete();
  }

  // Normalize to [0..1] coordinates relative to the detection surface
  const invW = 1 / Math.max(1, w - 1);
  const invH = 1 / Math.max(1, h - 1);
  return rawQuads.map((q) => ({
    name: q.name,
    points: q.points.map(([x, y]): Point2D => [x * invW, y * invH]),
  }));
}
