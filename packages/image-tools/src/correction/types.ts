import type { ImageCorrectionClient } from "./types/options.js";

export type {
  CorrectionDiagnosticEvent,
  CorrectionDiagnosticHandler,
  CorrectionDiagnosticOptions,
  CorrectionDiagnostics,
  DiagnosticLevel,
} from "./types/diagnostics.js";
export type {
  CandidateQuality,
  CropResult,
  DocumentCandidate,
  DocumentScanDiagnostic,
  FramePaddingRun,
  OrientationPrediction,
  OrientationStrategy,
  Point2D,
  RectBox,
  ScannerLine,
} from "./types/geometry.js";
export type {
  DocumentSegmentationOptions,
  DocumentSegmentationOutputType,
  ImageCorrectionCapability,
  ImageCorrectionClient,
  ImageCorrectionMetadata,
  ImageCorrectionMode,
  ImageCorrectionOptions,
  ImageCorrectionResult,
  ImageCorrectionTools,
  ProcessingMode,
  StageTimings,
} from "./types/options.js";
export type { WorkerPayload, WorkerRequest, WorkerResponse } from "./types/protocol.js";

declare global {
  interface Window {
    imageCorrectionClient?: ImageCorrectionClient;
    registerImageCorrectionClient?: (client: ImageCorrectionClient) => void;
  }
}
