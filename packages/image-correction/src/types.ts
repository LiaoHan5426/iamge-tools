export type ImageCorrectionMode = "auto" | "standard" | "low-memory" | "compatibility";
export type ProcessingMode = Exclude<ImageCorrectionMode, "auto">;

export interface ImageCorrectionTools {
  /** Maximum long edge in pixels, or zero to preserve resolution. */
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
}

export interface ImageCorrectionOptions {
  mode?: ImageCorrectionMode;
  orientation?: boolean;
  deskew?: boolean;
  crop?: boolean;
  tools?: ImageCorrectionTools;
  /** Custom orientation provider for the classic Canvas entry. */
  predictOrientation?: (image: HTMLImageElement) => Promise<OrientationPrediction | null>;
}

/** Some fields are available only when the corresponding stage ran. */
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
  geometry?: string | null;
  cropKind?: string | null;
  /** [left, top, width, height] in pixels before cropping. */
  cropRectangle?: number[] | null;
  framePaddingRuns?: number;
  paperPaddingPixels?: number;
  thinEdgePixels?: number;
  legacyDeskew?: number;
}

export interface ImageCorrectionResult {
  corrected: boolean;
  /** Null if the original file can be reused. */
  blob: Blob | null;
  cropSource?: Blob;
  metadata: ImageCorrectionMetadata;
}

export interface ImageCorrectionCapability {
  supported: boolean;
  reason: string;
  simdSupported: boolean;
  workerSupported?: boolean;
  workerReason?: string;
  compatibilitySupported?: boolean;
  mode?: "compatibility";
}

export interface ImageCorrectionClient {
  browserImageCorrectionCapability(): ImageCorrectionCapability;
  correctImageFile(file: Blob, options?: ImageCorrectionOptions): Promise<ImageCorrectionResult>;
  disposeImageCorrectionWorker(): void;
}

export interface WorkerPayload extends Pick<
  ImageCorrectionOptions,
  "orientation" | "deskew" | "crop" | "tools"
> {
  arrayBuffer: ArrayBuffer;
  mimeType: string;
  lowMemoryMode?: boolean;
  orientationPrediction?: OrientationPrediction | null;
}

export interface WorkerRequest {
  requestId: number;
  payload: WorkerPayload;
}

export type WorkerResponse = { requestId: number } & (
  | { diagnostic: true; stage: string; details?: unknown }
  | { diagnostic?: false; ok: true; result: ImageCorrectionResult }
  | { diagnostic?: false; ok: false; error: string; fatal: boolean }
);

declare global {
  interface Window {
    imageCorrectionClient?: ImageCorrectionClient;
    registerImageCorrectionClient?: (client: ImageCorrectionClient) => void;
  }
}
