import type { CV as OpenCv } from "@techstark/opencv-js";
import { applyCleanToSurface } from "../clean/index.js";
import type { CleanOptions } from "../clean/types.js";
import {
  canvasToBlob,
  createSurface,
  getContext2d,
  getImageDimensions,
  releaseSurface,
  scaleToLimit,
} from "../core/surface.js";
import { nowMs, type CanvasSurface, type ImageSource, type StageTimings } from "../core/types.js";
import { applyEnhanceToSurface } from "../enhance/index.js";
import type { EnhanceOptions } from "../enhance/types.js";
import { cropBounds } from "./crop/bounds.js";
import { cleanThinEdges, paintFramePadding } from "./crop/edge-cleanup.js";
import { detectDocumentContourQuadsOpenCv, type DetectedPaperQuad } from "./geometry/contour.js";
import { isValidQuad } from "./geometry/math.js";
import { scanDocument } from "./geometry/scanner.js";
import { analyzeSkewOpenCv, improvesAlignment } from "./geometry/skew.js";
import { renderPerspective } from "./render/perspective.js";
import type {
  DocumentScanDiagnostic,
  ImageCorrectionMetadata,
  ImageCorrectionResult,
  ImageCorrectionTools,
  Point2D,
} from "./types.js";

export interface DocumentProcessOptions {
  maxPixels?: number;
  maxSide?: number;
  deskew?: boolean;
  fallbackDeskew?: number;
  rotation?: number;
  crop?: boolean;
  mimeType?: string;
  tools?: ImageCorrectionTools;
  enhance?: EnhanceOptions | false;
  clean?: CleanOptions | false;
  cv?: OpenCv | null;
  /** Optional external normalized [0..1] paper quads (e.g. from ONNX segmentation). */
  extraPaperQuads?: readonly DetectedPaperQuad[];
}

interface ScanPlan {
  points: Point2D[];
  diagnostic?: DocumentScanDiagnostic;
  manual?: boolean;
}

export async function processDocumentSurface(
  image: ImageSource,
  options: DocumentProcessOptions = {},
): Promise<ImageCorrectionResult> {
  const started = nowMs();
  const { width: originalWidth, height: originalHeight } = getImageDimensions(image);
  const tools = options.tools || {};
  let limit = Number(tools.limit) || 0;
  let padding = Number(tools.padding);
  let maxPixels = options.maxPixels || 16000000;
  let maxSide = options.maxSide || 8192;
  const surfaces: CanvasSurface[] = [];

  if (limit === 1080 || limit === 720 || limit === 480) {
    maxPixels = Math.min(maxPixels, Math.floor((limit * limit * 16) / 9));
    maxSide = Math.min(maxSide, Math.floor((limit * 16) / 9));
  } else {
    limit = 0;
  }
  if (!Number.isFinite(padding) || padding < 0 || padding > 0.2) padding = 0.05;

  const allocate = (w: number, h: number): CanvasSurface => {
    const surface = createSurface(w, h);
    surfaces.push(surface);
    return surface;
  };
  const cleanup = () => {
    for (const s of surfaces) releaseSurface(s);
  };

  try {
    const [w, h] = scaleToLimit(originalWidth, originalHeight, maxPixels, maxSide, limit);
    let angle =
      -(options.rotation || 0) +
      (Number(tools.turn) || 0) +
      Math.max(-30, Math.min(30, Number(tools.fine) || 0));

    const source = allocate(w, h);
    const ctx = getContext2d(source, true);
    ctx.fillStyle = "#fff";
    ctx.fillRect(0, 0, w, h);
    ctx.drawImage(image, 0, 0, w, h);
    let resized = w !== originalWidth || h !== originalHeight;

    // Step 1: Document boundary & structural line scan
    const scanStart = nowMs();
    let plan: ScanPlan | null = null;
    if (tools.corners) {
      const corners = tools.corners;
      if (
        !Array.isArray(corners) ||
        corners.length !== 4 ||
        !corners.every(
          (point) =>
            Array.isArray(point) &&
            point.length === 2 &&
            point.every((n) => typeof n === "number" && n >= 0 && n <= 1),
        )
      ) {
        throw new Error("四角坐标无效");
      }
      const points: Point2D[] = corners.map((point) => [point[0] * (w - 1), point[1] * (h - 1)]);
      if (!isValidQuad(points)) throw new Error("四角必须构成有效凸四边形");
      plan = { points, manual: true };
    } else if (source.width >= 24 && source.height >= 24) {
      const contourQuads: DetectedPaperQuad[] = [];
      if (options.extraPaperQuads && options.extraPaperQuads.length) {
        contourQuads.push(...options.extraPaperQuads);
      }
      if (options.cv && options.deskew !== false) {
        contourQuads.push(...detectDocumentContourQuadsOpenCv(options.cv, source));
      }
      const scanned = await scanDocument(source, options.deskew !== false, contourQuads);
      plan = { points: scanned.points, diagnostic: scanned.diagnostic };
    }
    const scanMs = Math.round(nowMs() - scanStart);

    const changed = Boolean(
      plan &&
      (plan.manual || (plan.diagnostic && plan.diagnostic.ranked[0] !== plan.diagnostic.best)),
    );
    let legacyDeskew =
      !changed && options.deskew !== false ? Number(options.fallbackDeskew) || 0 : 0;
    if (legacyDeskew && !improvesAlignment(source, legacyDeskew)) legacyDeskew = 0;
    angle -= legacyDeskew;

    // Step 2: Perspective render (OpenCV 5.0 WASM fast path or optimized TS fallback)
    let paperPaddingPixels = 0;
    let renderBackend: "opencv" | "js" | "canvas" = "canvas";
    const padPaper = Boolean(
      changed && plan && !plan.manual && plan.diagnostic?.best.name === "仅小角度纠偏",
    );
    const renderStart = nowMs();
    let surface: CanvasSurface = source;
    if (changed && plan) {
      const rendered = await renderPerspective(
        source,
        plan.points,
        maxPixels,
        maxSide,
        limit,
        padPaper,
        options.cv,
      );
      paperPaddingPixels = rendered.paperPaddingPixels;
      renderBackend = rendered.backend;
      surfaces.push(rendered.surface);
      releaseSurface(source);
      surface = rendered.surface;

      // Two-stage hybrid polish: when a neural segmentation quad extracted the document from
      // a desk/bed background, measure any residual text/table skew with sub-pixel OpenCV lines
      // and fold it into the upcoming rotation step (zero extra resample when rotating orientation).
      if (
        options.cv &&
        options.deskew !== false &&
        !plan.manual &&
        plan.diagnostic?.best.neural &&
        surface.width >= 64 &&
        surface.height >= 64
      ) {
        const previewScale = Math.min(1, 768 / Math.max(surface.width, surface.height));
        const pw = Math.max(32, Math.round(surface.width * previewScale));
        const ph = Math.max(32, Math.round(surface.height * previewScale));
        const previewCanvas = createSurface(pw, ph);
        let previewMat: ReturnType<OpenCv["matFromImageData"]> | null = null;
        try {
          const pCtx = getContext2d(previewCanvas, true);
          pCtx.imageSmoothingEnabled = true;
          pCtx.drawImage(surface, 0, 0, pw, ph);
          previewMat = options.cv.matFromImageData(pCtx.getImageData(0, 0, pw, ph));
          const postSkew = analyzeSkewOpenCv(options.cv, previewMat);
          if (
            postSkew.angleSource === "small_angle" &&
            postSkew.lineCount >= 8 &&
            postSkew.confidence >= 0.72 &&
            Math.abs(postSkew.angle) >= 0.35 &&
            Math.abs(postSkew.angle) <= 8 &&
            improvesAlignment(surface, postSkew.angle)
          ) {
            angle -= postSkew.angle;
          }
        } catch {
          // Keep perspective warp output untouched if post-deskew probe fails.
        } finally {
          if (previewMat) previewMat.delete();
          releaseSurface(previewCanvas);
        }
      }
    }
    const renderMs = Math.round(nowMs() - renderStart);

    // Step 3: Orientation / fine angle rotation
    if (angle) {
      const radians = (angle * Math.PI) / 180;
      const cos = Math.abs(Math.cos(radians));
      const sin = Math.abs(Math.sin(radians));
      const rotatedWidth = Math.ceil(surface.width * cos + surface.height * sin - 1e-8);
      const rotatedHeight = Math.ceil(surface.width * sin + surface.height * cos - 1e-8);
      const [rw, rh] = scaleToLimit(rotatedWidth, rotatedHeight, maxPixels, maxSide, limit);
      const rotated = allocate(rw, rh);
      const rotationContext = getContext2d(rotated);
      rotationContext.fillStyle = "#fff";
      rotationContext.fillRect(0, 0, rotated.width, rotated.height);
      rotationContext.translate(rotated.width / 2, rotated.height / 2);
      rotationContext.scale(rw / rotatedWidth, rh / rotatedHeight);
      rotationContext.rotate(radians);
      rotationContext.drawImage(surface, -surface.width / 2, -surface.height / 2);
      resized = resized || rw !== rotatedWidth || rh !== rotatedHeight;
      releaseSurface(surface);
      surface = rotated;
    }

    // Step 4: Automatic crop & edge cleanup
    const cropStart = nowMs();
    let crop = options.crop === false ? null : cropBounds(surface, padding) || null;
    let cropRectangle: number[] | null = null;
    let cropSource: CanvasSurface | null = null;

    if (crop) {
      const box = crop.box;
      const left = Math.floor((box[0] * surface.width) / crop.width);
      const top = Math.floor((box[1] * surface.height) / crop.height);
      const right = Math.ceil((box[2] * surface.width) / crop.width);
      const bottom = Math.ceil((box[3] * surface.height) / crop.height);
      if (
        right - left < 8 ||
        bottom - top < 8 ||
        (right - left === surface.width && bottom - top === surface.height)
      ) {
        crop = null;
      } else {
        cropRectangle = [left, top, right - left, bottom - top];
        const clipped = allocate(right - left, bottom - top);
        getContext2d(clipped).drawImage(
          surface,
          left,
          top,
          clipped.width,
          clipped.height,
          0,
          0,
          clipped.width,
          clipped.height,
        );
        paintFramePadding(clipped, crop, left, top, surface.width, surface.height);
        if (tools.keepCropSource) cropSource = surface;
        else releaseSurface(surface);
        surface = clipped;
      }
    }

    const thinEdgePixels =
      options.crop === false
        ? 0
        : cleanThinEdges(surface, () => {
            if (tools.keepCropSource && !cropSource) {
              cropSource = allocate(surface.width, surface.height);
              getContext2d(cropSource).drawImage(surface, 0, 0);
            }
          });
    const cropMs = Math.round(nowMs() - cropStart);

    // Step 5: Optional in-memory stain/background cleaning (before sharpening!)
    let cleanApplied = false;
    let cleanMs = 0;
    if (options.clean && typeof options.clean === "object") {
      const cleanOut = applyCleanToSurface(surface, options.clean, options.cv);
      cleanApplied = cleanOut.backgroundNormalized || cleanOut.stainsCleaned > 0;
      cleanMs = cleanOut.elapsedMs;
    }

    // Step 6: Optional in-memory clarity enhancement
    let enhanceApplied = false;
    let enhanceMs = 0;
    if (options.enhance && typeof options.enhance === "object") {
      const enhanceOut = applyEnhanceToSurface(surface, options.enhance, options.cv);
      enhanceApplied = enhanceOut.sharpenApplied || enhanceOut.contrastApplied;
      enhanceMs = enhanceOut.elapsedMs;
    }

    const corrected = Boolean(
      angle || resized || changed || crop || thinEdgePixels || cleanApplied || enhanceApplied,
    );

    const timings: StageTimings = {
      scanMs,
      renderMs,
      cropMs,
      ...(cleanMs > 0 ? { cleanMs } : {}),
      ...(enhanceMs > 0 ? { enhanceMs } : {}),
      totalMs: Math.round(nowMs() - started),
    };

    const metadata: ImageCorrectionMetadata = {
      originalWidth,
      originalHeight,
      outputWidth: surface.width,
      outputHeight: surface.height,
      resized,
      perspectiveApplied: changed,
      renderBackend,
      legacyDeskew,
      paperPaddingPixels,
      geometry: legacyDeskew
        ? "已验证的小角度纠偏"
        : plan
          ? plan.manual
            ? "手动四角"
            : (plan.diagnostic?.best.name ?? null)
          : null,
      cropKind: crop ? crop.kind : null,
      framePaddingRuns: crop && crop.framePadding ? crop.framePadding.length : 0,
      thinEdgePixels,
      cropRectangle,
      cleanApplied,
      enhanceApplied,
      timings,
    };

    if (!corrected) return { corrected: false, blob: null, metadata };

    const encodeStart = nowMs();
    const mimeType = options.mimeType === "image/png" ? "image/png" : "image/jpeg";
    const blob = await canvasToBlob(surface, mimeType, 0.92);
    const encodeMs = Math.round(nowMs() - encodeStart);
    metadata.timings = {
      ...timings,
      encodeMs,
      totalMs: Math.round(nowMs() - started),
    };

    const output: ImageCorrectionResult = { corrected: true, blob, metadata };
    if (cropSource) {
      output.cropSource = await canvasToBlob(cropSource, "image/png", 0.92);
    }
    return output;
  } finally {
    cleanup();
  }
}
