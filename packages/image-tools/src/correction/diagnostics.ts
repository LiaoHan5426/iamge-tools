import { createSurface, getContext2d, releaseSurface } from "../core/surface.js";
import { nowMs, type CanvasSurface } from "../core/types.js";
import type {
  CorrectionDiagnosticEvent,
  CorrectionDiagnosticHandler,
  CorrectionDiagnosticOptions,
  CorrectionDiagnostics,
  DiagnosticLevel,
  DocumentScanDiagnostic,
  Point2D,
  ProcessingMode,
} from "./types.js";

export type DiagnosticReport = (stage: string, details?: unknown, snapshot?: ImageData) => void;

/** Passed to shared processing steps so they can report without knowing the route. */
export interface DiagnosticSink {
  report: DiagnosticReport;
  verbose: boolean;
  /** Long side of step snapshots in pixels; 0 disables them. */
  snapshotSize: number;
}

export interface DiagnosticReporter {
  level: DiagnosticLevel;
  snapshotSize: number;
  source(source: CorrectionDiagnosticEvent["source"]): DiagnosticReport;
  sink(source: ProcessingMode): DiagnosticSink;
}

const SCAN_CANDIDATE_LIMIT = 25;
const DEFAULT_SNAPSHOT_SIZE = 480;

const logToConsole: CorrectionDiagnosticHandler = (event) => {
  if (typeof console === "undefined") return;
  // oxlint-disable-next-line no-console -- `diagnostics: true` explicitly asks for console output.
  console.debug(
    `[image-tools] +${event.elapsedMs}ms ${event.source} · ${event.stage}`,
    event.details === undefined ? "" : event.details,
    ...(event.snapshot ? [event.snapshot] : []),
  );
};

function snapshotSizeOf(option: CorrectionDiagnosticOptions["snapshots"]): number {
  if (option === true) return DEFAULT_SNAPSHOT_SIZE;
  if (typeof option !== "number" || !(option > 0)) return 0;
  return Math.max(64, Math.min(2048, Math.round(option)));
}

export function createDiagnosticReporter(
  option: CorrectionDiagnostics | undefined,
): DiagnosticReporter | null {
  if (!option) return null;
  const config: CorrectionDiagnosticOptions =
    option === true ? {} : typeof option === "function" ? { onEvent: option } : option;
  const onEvent = config.onEvent || logToConsole;
  const level: DiagnosticLevel = config.level === "verbose" ? "verbose" : "basic";
  const snapshotSize = snapshotSizeOf(config.snapshots);
  const started = nowMs();

  const source = (from: CorrectionDiagnosticEvent["source"]): DiagnosticReport => {
    return (stage, details, snapshot) => {
      try {
        onEvent({
          source: from,
          stage,
          details,
          elapsedMs: Math.round(nowMs() - started),
          ...(snapshot ? { snapshot } : {}),
        });
      } catch {
        // A faulty handler must never change the correction result.
      }
    };
  };

  return {
    level,
    snapshotSize,
    source,
    sink: (from) => ({ report: source(from), verbose: level === "verbose", snapshotSize }),
  };
}

/** Downscaled copy of `surface`, optionally outlining a quad given in its pixel coordinates. */
export function captureSnapshot(
  surface: CanvasSurface,
  maxSide: number,
  outline?: readonly Point2D[],
): ImageData {
  const scale = Math.min(1, maxSide / Math.max(surface.width, surface.height));
  const width = Math.max(1, Math.round(surface.width * scale));
  const height = Math.max(1, Math.round(surface.height * scale));
  const thumb = createSurface(width, height);
  try {
    const ctx = getContext2d(thumb, true);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(surface, 0, 0, width, height);
    if (outline && outline.length > 2) {
      ctx.strokeStyle = "#16a34a";
      ctx.lineWidth = 2;
      ctx.beginPath();
      outline.forEach(([x, y], index) => {
        if (index === 0) ctx.moveTo(x * scale, y * scale);
        else ctx.lineTo(x * scale, y * scale);
      });
      ctx.closePath();
      ctx.stroke();
    }
    return ctx.getImageData(0, 0, width, height);
  } finally {
    releaseSurface(thumb);
  }
}

const round = (value: number | undefined): number | undefined =>
  value === undefined ? undefined : Math.round(value * 1000) / 1000;

export function summarizeScan(
  scan: DocumentScanDiagnostic,
  verbose: boolean,
): Record<string, unknown> {
  return {
    best: scan.best.name,
    reason: scan.reason,
    lines: scan.counts,
    families: scan.families,
    candidates: scan.ranked.length,
    rejected: scan.ranked.filter((c) => c.rejected).length,
    ms: scan.ms,
    ...(verbose
      ? {
          scanSize: [scan.w, scan.h],
          ranked: scan.ranked.slice(0, SCAN_CANDIDATE_LIMIT).map((c) => ({
            name: c.name,
            score: round(c.score),
            rejected: c.rejected,
            edge: round(c.edge),
            neuralConfidence: round(c.neuralConfidence),
            quality: c.q,
            points: c.p,
          })),
        }
      : {}),
  };
}
