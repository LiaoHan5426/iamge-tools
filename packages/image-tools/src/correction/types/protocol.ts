import type { CleanOptions } from "../../clean/types.js";
import type { EnhanceOptions } from "../../enhance/types.js";
import type { DiagnosticLevel } from "./diagnostics.js";
import type { OrientationPrediction, OrientationStrategy } from "./geometry.js";
import type {
  DocumentSegmentationOptions,
  ImageCorrectionResult,
  ImageCorrectionTools,
} from "./options.js";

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
