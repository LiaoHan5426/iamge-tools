import type { CV as OpenCv } from "@techstark/opencv-js";
import { applyCleanToSurface } from "../clean/index.js";
import type { CleanOptions, ResolvedCleanParams } from "../clean/types.js";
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
import type { EnhanceOptions, ResolvedEnhanceParams } from "../enhance/types.js";
import { cropBounds } from "./crop/bounds.js";
import { cleanThinEdges, paintFramePadding } from "./crop/edge-cleanup.js";
import { captureSnapshot, summarizeScan, type DiagnosticSink } from "./diagnostics.js";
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
  enhance?: EnhanceOptions | boolean;
  clean?: CleanOptions | boolean;
  cv?: OpenCv | null;
  /** Optional external normalized [0..1] paper quads (e.g. from ONNX segmentation). */
  extraPaperQuads?: readonly DetectedPaperQuad[];
  diagnostics?: DiagnosticSink;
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
  const report = options.diagnostics?.report;
  const snapshotSize = options.diagnostics?.snapshotSize || 0;
  const reportStep = (
    stage: string,
    details: Record<string, unknown>,
    target: CanvasSurface,
    outline?: Point2D[],
  ) => {
    if (!report) return;
    const snapshot = snapshotSize ? captureSnapshot(target, snapshotSize, outline) : undefined;
    report(stage, { ...details, size: [target.width, target.height] }, snapshot);
  };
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
    reportStep("工作分辨率", { originalSize: [originalWidth, originalHeight], resized }, source);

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
      report?.("文档几何扫描", {
        workingSize: [w, h],
        externalQuads: contourQuads.map((quad) => quad.name),
        ...summarizeScan(scanned.diagnostic, Boolean(options.diagnostics?.verbose)),
      });
    }
    const scanMs = Math.round(nowMs() - scanStart);

    const changed = Boolean(
      plan &&
      (plan.manual || (plan.diagnostic && plan.diagnostic.ranked[0] !== plan.diagnostic.best)),
    );
    const fallbackDeskew = Number(options.fallbackDeskew) || 0;
    let legacyDeskew = !changed && options.deskew !== false ? fallbackDeskew : 0;
    const legacyRejected = Boolean(legacyDeskew && !improvesAlignment(source, legacyDeskew));
    if (legacyRejected) legacyDeskew = 0;
    angle -= legacyDeskew;
    reportStep(
      "几何方案",
      {
        plan: plan ? (plan.manual ? "手动四角" : plan.diagnostic?.best.name) : null,
        perspective: changed,
        fallbackDeskew,
        legacyDeskew,
        legacyRejected,
        rotation: angle,
      },
      source,
      changed && plan ? plan.points : undefined,
    );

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
      reportStep("透视渲染", { backend: renderBackend, paperPaddingPixels }, surface);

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
            report?.("分割后残余纠斜", { angle: postSkew.angle, confidence: postSkew.confidence });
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
      reportStep("旋转", { angle }, surface);
    }

    // Step 4: Automatic crop & edge cleanup
    const cropStart = nowMs();
    let crop = options.crop === false ? null : cropBounds(surface, padding) || null;
    const cropCandidate = crop ? crop.kind : null;
    const preCropSize = [surface.width, surface.height];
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
    if (options.crop !== false) {
      reportStep(
        "自动裁剪",
        {
          candidate: cropCandidate,
          applied: Boolean(crop),
          rectangle: cropRectangle,
          preCropSize,
          framePaddingRuns: crop && crop.framePadding ? crop.framePadding.length : 0,
          thinEdgePixels,
        },
        surface,
      );
    }

    // Step 5: Stain/background cleaning measures the cropped page only, and must precede
    // sharpening so specks and shadow borders are not amplified first.
    let cleanApplied = false;
    let cleanMs = 0;
    let cleanParams: ResolvedCleanParams | undefined;
    let stainsCleaned: number | undefined;
    const cleanOptions = options.clean === true ? {} : options.clean || null;
    if (cleanOptions) {
      const cleanOut = applyCleanToSurface(surface, cleanOptions, options.cv);
      cleanApplied = cleanOut.backgroundNormalized || cleanOut.stainsCleaned > 0;
      cleanMs = cleanOut.elapsedMs;
      cleanParams = cleanOut.params;
      stainsCleaned = cleanOut.stainsCleaned;
      reportStep(
        "底色清理",
        {
          ...cleanOut.params,
          backgroundNormalized: cleanOut.backgroundNormalized,
          stainsCleaned: cleanOut.stainsCleaned,
          backend: cleanOut.backend,
        },
        surface,
      );
    }

    // Step 6: Enhancement re-measures the cleaned page, so its contrast and sharpening
    // account for what cleaning already did.
    let enhanceApplied = false;
    let enhanceMs = 0;
    let enhanceParams: ResolvedEnhanceParams | undefined;
    const enhanceOptions = options.enhance === true ? {} : options.enhance || null;
    if (enhanceOptions) {
      const enhanceOut = applyEnhanceToSurface(surface, enhanceOptions, options.cv);
      enhanceApplied = enhanceOut.sharpenApplied || enhanceOut.contrastApplied;
      enhanceMs = enhanceOut.elapsedMs;
      enhanceParams = enhanceOut.params;
      reportStep(
        "清晰度增强",
        {
          ...enhanceOut.params,
          contrastApplied: enhanceOut.contrastApplied,
          sharpenApplied: enhanceOut.sharpenApplied,
          backend: enhanceOut.backend,
        },
        surface,
      );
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
      ...(cleanParams ? { cleanParams, stainsCleaned } : {}),
      ...(enhanceParams ? { enhanceParams } : {}),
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
