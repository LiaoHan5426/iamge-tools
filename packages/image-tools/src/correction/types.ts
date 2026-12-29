import type {
  BrowserCapability,
  ImageProcessingMode,
  ProcessingMode,
  StageTimings,
} from "../core/types.js";
import type { CleanOptions, ResolvedCleanParams } from "../clean/types.js";
import type { EnhanceOptions, ResolvedEnhanceParams } from "../enhance/types.js";

export type ImageCorrectionMode = ImageProcessingMode;
export type { ProcessingMode, StageTimings };

export type Point2D = [number, number];
export type RectBox = [number, number, number, number];
export type FramePaddingRun = [number, number, number, number, string, boolean, boolean];

export type OrientationStrategy = "fast" | "accurate";

export type DocumentSegmentationOutputType = "auto" | "corner-heatmap" | "mask";

export interface DocumentSegmentationOptions {
  /**
   * URL to an ONNX document segmentation / corner-detection model.
   * When omitted, uses the built-in Apache-2.0 DocAligner LCNet100 model
   * (`models/docaligner-lcnet100.onnx`).
   */
  modelUrl?: string;
  /**
   * Output interpretation:
   * - `"auto"` (default): `[1, 4, H, W]` -> corner heatmap (DocAligner); `[1, 1|2, H, W]` -> binary mask
   * - `"corner-heatmap"`: 4-channel TL/TR/BR/BL corner probability heatmaps
   * - `"mask"`: 1- or 2-channel foreground document probability/logit mask
   */
  outputType?: DocumentSegmentationOutputType;
  /** Square model input size in pixels (default: 256). */
  inputSize?: number;
  /** Input channel order (default: `"bgr"` for built-in DocAligner / heatmap, `"rgb"` for custom mask). */
  channelOrder?: "bgr" | "rgb";
  /** Heatmap peak or foreground probability threshold in [0..1] (default: 0.3 for heatmap, 0.5 for mask). */
  threshold?: number;
  /** Per-channel normalization mean (default: `[0, 0, 0]` for DocAligner, ImageNet for custom mask). */
  mean?: [number, number, number];
  /** Per-channel normalization std (default: `[1, 1, 1]` for DocAligner, ImageNet for custom mask). */
  std?: [number, number, number];
  /** Optional symmetric dark border padding ratio before inference (default: 0). */
  padRatio?: number;
}

export interface ImageCorrectionTools {
  /** Short-edge cap of 1080, 720 or 480 (long edge at most 16:9 of it); other values keep resolution. */
  limit?: number;
  padding?: number;
  turn?: number;
  fine?: number;
  /** Four normalized [x, y] points in perimeter order. */
  corners?: number[][] | null;
  keepCropSource?: boolean;
}

export interface OrientationPrediction {
  orientation: number;
  confidence: number;
  margin: number;
  consistency: number;
  scores?: number[];
  probabilities?: number[];
  viewOrientations?: number[];
  local?: boolean;
  /** Number of agreeing text tiles when the direction came from the tile vote. */
  tiles?: number;
  earlyExit?: boolean;
}

export type DiagnosticLevel = "basic" | "verbose";

export interface CorrectionDiagnosticEvent {
  /** Route that emitted the event; `"client"` for routing decisions on the calling thread. */
  source: ProcessingMode | "client";
  stage: string;
  details?: unknown;
  /** Milliseconds since this file's correction started on the calling thread. */
  elapsedMs: number;
  /**
   * Thumbnail of the page right after this core pipeline step, when `snapshots` is on.
   * The `几何方案` snapshot outlines the chosen quad on the not-yet-warped page.
   */
  snapshot?: ImageData;
}

export type CorrectionDiagnosticHandler = (event: CorrectionDiagnosticEvent) => void;

export interface CorrectionDiagnosticOptions {
  /** `"basic"` (default) reports stage decisions; `"verbose"` adds every document scan candidate. */
  level?: DiagnosticLevel;
  /** Receives each event; defaults to `console.debug`. */
  onEvent?: CorrectionDiagnosticHandler;
  /**
   * Attach a thumbnail to each core pipeline step event; `true` uses a 480 px long side,
   * a number sets it (64..2048). Costs one downscale and pixel copy per step.
   */
  snapshots?: boolean | number;
}

/** `true` logs to the console, a function receives events, omitted or `false` disables reporting. */
export type CorrectionDiagnostics =
  | boolean
  | CorrectionDiagnosticHandler
  | CorrectionDiagnosticOptions;

export interface ImageCorrectionOptions {
  mode?: ImageCorrectionMode;
  /** Stage-by-stage diagnostics for troubleshooting; off by default. */
  diagnostics?: CorrectionDiagnostics;
  orientation?: boolean;
  /** "fast" uses adaptive early-exit when single-view confidence is high; "accurate" always runs 4 views. */
  orientationStrategy?: OrientationStrategy;
  deskew?: boolean;
  crop?: boolean;
  tools?: ImageCorrectionTools;
  /**
   * Post-correction clarity enhancement on the cropped page (zero re-encoding).
   * `true` estimates every parameter from the image; an object overrides individual ones.
   */
  enhance?: EnhanceOptions | boolean;
  /**
   * Post-correction stain/background cleanup on the cropped page, before enhancement.
   * `true` estimates every parameter from the image; an object overrides individual ones.
   */
  clean?: CleanOptions | boolean;
  /** Optional ONNX document segmentation (`true` uses built-in DocAligner LCNet100, or pass custom options). */
  segmentation?: boolean | DocumentSegmentationOptions;
  /** Custom orientation provider for the classic Canvas entry. */
  predictOrientation?: ((image: HTMLImageElement) => Promise<OrientationPrediction | null>) | null;
  fallbackReason?: string;
}

export interface ImageCorrectionMetadata {
  requestedMode?: ImageCorrectionMode;
  processingMode?: ProcessingMode;
  fallbackReason?: string | null;
  geometryFallbackReason?: string | null;
  lowMemoryMode?: boolean;
  degraded?: boolean;
  resized?: boolean;
  originalWidth?: number;
  originalHeight?: number;
  outputWidth?: number;
  outputHeight?: number;
  orientation?: number;
  orientationConfidence?: number;
  orientationMargin?: number;
  orientationConsistency?: number;
  orientationAvailable?: boolean;
  orientationApplied?: boolean;
  deskewAngle?: number;
  deskewConfidence?: number;
  deskewApplied?: boolean;
  largeAngleVerified?: boolean;
  verificationAngle?: number | null;
  perspectiveApplied?: boolean;
  renderBackend?: "opencv" | "js" | "canvas";
  geometry?: string | null;
  cropKind?: string | null;
  /** [left, top, width, height] in pixels before cropping. */
  cropRectangle?: number[] | null;
  framePaddingRuns?: number;
  paperPaddingPixels?: number;
  thinEdgePixels?: number;
  legacyDeskew?: number;
  enhanceApplied?: boolean;
  cleanApplied?: boolean;
  /** Parameters used for enhancement, which of them were estimated, and the measurements behind them. */
  enhanceParams?: ResolvedEnhanceParams;
  /** Parameters used for cleanup, which of them were estimated, and the measurements behind them. */
  cleanParams?: ResolvedCleanParams;
  stainsCleaned?: number;
  segmentationApplied?: boolean;
  segmentationConfidence?: number;
  segmentationQuad?: Point2D[] | null;
  timings?: StageTimings;
}

export interface ImageCorrectionResult {
  corrected: boolean;
  /** Null if the original file can be reused. */
  blob: Blob | null;
  cropSource?: Blob;
  metadata: ImageCorrectionMetadata;
}

export type ImageCorrectionCapability = BrowserCapability;

export interface ImageCorrectionClient {
  browserImageCorrectionCapability(): ImageCorrectionCapability;
  correctImageFile(file: Blob, options?: ImageCorrectionOptions): Promise<ImageCorrectionResult>;
  warmupImageCorrectionWorker?(mode?: Exclude<ProcessingMode, "compatibility">): Promise<void>;
  disposeImageCorrectionWorker(): void;
}

export interface ScannerLine {
  a: Point2D;
  b: Point2D;
  m: number;
  b0: number;
  vertical: boolean;
  paper: boolean;
  sign?: number;
  support?: number;
  density?: number;
  text?: boolean;
  weight: number;
  span?: [number, number];
}

export interface CandidateQuality {
  cluster: number;
  colored: number;
  retain: number;
  residual: number;
  parallel: number;
  baseline: number;
  lost: number;
  blank: number;
  scale: number;
  stretch: number;
}

export interface DocumentCandidate {
  name: string;
  p: Point2D[];
  paper?: boolean;
  neural?: boolean;
  neuralConfidence?: number;
  geometricEdge?: number;
  edge?: number;
  score?: number;
  rejected?: string;
  q?: CandidateQuality;
}

export interface DocumentScanDiagnostic {
  w: number;
  h: number;
  lines: ScannerLine[];
  counts: string;
  families: string;
  ranked: DocumentCandidate[];
  best: DocumentCandidate;
  ms: number;
  reason: string;
}

export interface CropResult {
  box: RectBox;
  width: number;
  height: number;
  kind: string;
  framePadding?: FramePaddingRun[];
}

export interface WorkerPayload {
  action?: "correct" | "warmup" | "pipeline";
  arrayBuffer?: ArrayBuffer;
  mimeType?: string;
  lowMemoryMode?: boolean;
  orientationPrediction?: OrientationPrediction | null;
  orientation?: boolean;
  orientationStrategy?: OrientationStrategy;
  deskew?: boolean;
  crop?: boolean;
  tools?: ImageCorrectionTools;
  enhance?: EnhanceOptions | boolean;
  clean?: CleanOptions | boolean;
  segmentation?: boolean | DocumentSegmentationOptions;
  /** Workers only post diagnostic messages when a level is set. */
  diagnostics?: DiagnosticLevel;
  /** Long side of step snapshots; 0 or omitted disables them. */
  diagnosticSnapshots?: number;
}

export interface WorkerRequest {
  requestId: number;
  payload: WorkerPayload;
}

export type WorkerResponse = { requestId: number } & (
  | { diagnostic: true; stage: string; details?: unknown; snapshot?: ImageData }
  | { diagnostic?: false; ok: true; result: ImageCorrectionResult }
  | { diagnostic?: false; ok: false; error: string; fatal: boolean }
);

declare global {
  interface Window {
    imageCorrectionClient?: ImageCorrectionClient;
    registerImageCorrectionClient?: (client: ImageCorrectionClient) => void;
  }
}
