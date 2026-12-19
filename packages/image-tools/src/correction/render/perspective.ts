import type { CV as OpenCv } from "@techstark/opencv-js";
import {
  createSurface,
  getContext2d,
  isWorkerScope,
  releaseSurface,
  scaleToLimit,
} from "../../core/surface.js";
import { nowMs, type CanvasSurface } from "../../core/types.js";
import { paperEdgeColors } from "../crop/edge-cleanup.js";
import { distance, projectiveMatrix } from "../geometry/math.js";
import type { Point2D } from "../types.js";

export interface PerspectiveRenderResult {
  surface: CanvasSurface;
  paperPaddingPixels: number;
  backend: "opencv" | "js";
}

function renderWithOpenCv(
  cv: OpenCv,
  source: CanvasSurface,
  points: readonly Point2D[],
  w: number,
  h: number,
  padPaper: boolean,
): PerspectiveRenderResult {
  const W = source.width;
  const H = source.height;
  const srcCtx = getContext2d(source, true);
  const srcImageData = srcCtx.getImageData(0, 0, W, H);
  const colorAt = padPaper && W >= 32 && H >= 32 ? paperEdgeColors(srcImageData.data, W, H) : null;

  const srcMat = cv.matFromImageData(srcImageData);
  const dstMat = new cv.Mat();
  const srcTri = cv.matFromArray(4, 1, cv.CV_32FC2, [
    points[0][0],
    points[0][1],
    points[1][0],
    points[1][1],
    points[2][0],
    points[2][1],
    points[3][0],
    points[3][1],
  ]);
  const dstTri = cv.matFromArray(4, 1, cv.CV_32FC2, [0, 0, w - 1, 0, w - 1, h - 1, 0, h - 1]);
  let transform: ReturnType<OpenCv["getPerspectiveTransform"]> | null = null;
  let paperPaddingPixels = 0;

  try {
    transform = cv.getPerspectiveTransform(srcTri, dstTri);
    // Use alpha = 0 for out-of-bounds pixels when paper padding is requested so we only
    // touch sparse wedge pixels in JS instead of scanning all pixels.
    const borderScalar = colorAt
      ? new cv.Scalar(255, 255, 255, 0)
      : new cv.Scalar(255, 255, 255, 255);
    cv.warpPerspective(
      srcMat,
      dstMat,
      transform,
      new cv.Size(w, h),
      cv.INTER_LINEAR,
      cv.BORDER_CONSTANT,
      borderScalar,
    );

    const result = createSurface(w, h);
    const dstCtx = getContext2d(result, true);
    const outImageData = dstCtx.createImageData(w, h);
    const outData = outImageData.data;
    outData.set(dstMat.data);

    if (colorAt) {
      const m = projectiveMatrix(points);
      const m0 = m[0];
      const m1 = m[1];
      const m2 = m[2];
      const m3 = m[3];
      const m4 = m[4];
      const m5 = m[5];
      const m6 = m[6];
      const m7 = m[7];
      const invW = 1 / Math.max(1, w - 1);
      const invH = 1 / Math.max(1, h - 1);

      for (let y = 0; y < h; y += 1) {
        const v = y * invH;
        const m1v2 = m1 * v + m2;
        const m4v5 = m4 * v + m5;
        const m7v1 = 1 + m7 * v;
        const rowOffset = y * w * 4;
        for (let x = 0; x < w; x += 1) {
          const i = rowOffset + x * 4;
          const alpha = outData[i + 3];
          if (alpha === 255) continue;
          if (alpha < 128) {
            const u = x * invW;
            const z = m7v1 + m6 * u;
            const sx = (m0 * u + m1v2) / z;
            const sy = (m3 * u + m4v5) / z;
            const color = colorAt(sx, sy);
            if (color) {
              outData[i] = color[0];
              outData[i + 1] = color[1];
              outData[i + 2] = color[2];
              paperPaddingPixels += 1;
            } else {
              outData[i] = 255;
              outData[i + 1] = 255;
              outData[i + 2] = 255;
            }
          }
          outData[i + 3] = 255;
        }
      }
    }

    dstCtx.putImageData(outImageData, 0, 0);
    return { surface: result, paperPaddingPixels, backend: "opencv" };
  } finally {
    srcMat.delete();
    dstMat.delete();
    srcTri.delete();
    dstTri.delete();
    if (transform) transform.delete();
  }
}

function renderWithJs(
  source: CanvasSurface,
  points: readonly Point2D[],
  w: number,
  h: number,
  padPaper: boolean,
): Promise<PerspectiveRenderResult> {
  const result = createSurface(w, h);
  const ctx = getContext2d(result, true);
  const W = source.width;
  const H = source.height;
  const m = projectiveMatrix(points);
  const m0 = m[0];
  const m1 = m[1];
  const m2 = m[2];
  const m3 = m[3];
  const m4 = m[4];
  const m5 = m[5];
  const m6 = m[6];
  const m7 = m[7];
  const invW = 1 / Math.max(1, w - 1);
  const invH = 1 / Math.max(1, h - 1);
  const maxX = W - 1;
  const maxY = H - 1;
  const sourcePixels = getContext2d(source, true).getImageData(0, 0, W, H).data;
  const colorAt = padPaper && W >= 32 && H >= 32 ? paperEdgeColors(sourcePixels, W, H) : null;
  const fullImage = ctx.createImageData(w, h);
  const data = fullImage.data;
  const inWorker = isWorkerScope();
  let paperPaddingPixels = 0;

  const processRows = (startY: number, endY: number) => {
    for (let y = startY; y < endY; y += 1) {
      const v = y * invH;
      const m1v2 = m1 * v + m2;
      const m4v5 = m4 * v + m5;
      const m7v1 = 1 + m7 * v;
      let i = y * w * 4;
      for (let x = 0; x < w; x += 1, i += 4) {
        const u = x * invW;
        const z = m7v1 + m6 * u;
        let sx = (m0 * u + m1v2) / z;
        let sy = (m3 * u + m4v5) / z;
        if (sx < -0.00001 || sy < -0.00001 || sx > maxX + 0.00001 || sy > maxY + 0.00001) {
          const color = colorAt ? colorAt(sx, sy) : null;
          if (color) {
            data[i] = color[0];
            data[i + 1] = color[1];
            data[i + 2] = color[2];
            paperPaddingPixels += 1;
          } else {
            data[i] = 255;
            data[i + 1] = 255;
            data[i + 2] = 255;
          }
          data[i + 3] = 255;
          continue;
        }
        if (sx < 0) sx = 0;
        else if (sx > maxX) sx = maxX;
        if (sy < 0) sy = 0;
        else if (sy > maxY) sy = maxY;

        const ix = sx | 0;
        const iy = sy | 0;
        const fx = sx - ix;
        const fy = sy - iy;
        const ifx = 1 - fx;
        const ify = 1 - fy;
        const ix1 = ix < maxX ? ix + 1 : maxX;
        const iy1 = iy < maxY ? iy + 1 : maxY;
        const rowA = iy * W;
        const rowC = iy1 * W;
        const a = (rowA + ix) * 4;
        const b = (rowA + ix1) * 4;
        const c = (rowC + ix) * 4;
        const d = (rowC + ix1) * 4;

        const w00 = ifx * ify;
        const w10 = fx * ify;
        const w01 = ifx * fy;
        const w11 = fx * fy;

        data[i] =
          sourcePixels[a] * w00 +
          sourcePixels[b] * w10 +
          sourcePixels[c] * w01 +
          sourcePixels[d] * w11;
        data[i + 1] =
          sourcePixels[a + 1] * w00 +
          sourcePixels[b + 1] * w10 +
          sourcePixels[c + 1] * w01 +
          sourcePixels[d + 1] * w11;
        data[i + 2] =
          sourcePixels[a + 2] * w00 +
          sourcePixels[b + 2] * w10 +
          sourcePixels[c + 2] * w01 +
          sourcePixels[d + 2] * w11;
        data[i + 3] = 255;
      }
    }
  };

  if (inWorker) {
    try {
      processRows(0, h);
      ctx.putImageData(fullImage, 0, 0);
      return Promise.resolve({ surface: result, paperPaddingPixels, backend: "js" });
    } catch (error) {
      releaseSurface(result);
      return Promise.reject(error instanceof Error ? error : new Error(String(error)));
    }
  }

  // On main thread (IE11 / legacy fallback), use 16ms time-budgeted chunks instead of 16-row ticks.
  return new Promise<PerspectiveRenderResult>((resolve, reject) => {
    let y = 0;
    const chunkRows = Math.max(32, Math.min(256, Math.ceil(262144 / Math.max(1, w))));
    const step = () => {
      try {
        const began = nowMs();
        do {
          const nextY = Math.min(h, y + chunkRows);
          processRows(y, nextY);
          y = nextY;
        } while (y < h && nowMs() - began < 16);

        if (y < h) {
          setTimeout(step, 0);
        } else {
          ctx.putImageData(fullImage, 0, 0);
          resolve({ surface: result, paperPaddingPixels, backend: "js" });
        }
      } catch (error) {
        releaseSurface(result);
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    };
    step();
  });
}

export function renderPerspective(
  source: CanvasSurface,
  points: readonly Point2D[],
  maxPixels: number,
  maxSide: number,
  shortSide: number,
  padPaper: boolean,
  cv?: OpenCv | null,
): Promise<PerspectiveRenderResult> {
  const width = Math.max(distance(points[0], points[1]), distance(points[2], points[3])) + 1;
  const height = Math.max(distance(points[0], points[3]), distance(points[1], points[2])) + 1;
  const [w, h] = scaleToLimit(Math.round(width), Math.round(height), maxPixels, maxSide, shortSide);

  if (
    cv &&
    typeof cv.warpPerspective === "function" &&
    typeof cv.getPerspectiveTransform === "function"
  ) {
    try {
      return Promise.resolve(renderWithOpenCv(cv, source, points, w, h, padPaper));
    } catch {
      // Fallback safely to pure-TS renderer if OpenCV hits an unexpected allocation issue.
    }
  }
  return renderWithJs(source, points, w, h, padPaper);
}
