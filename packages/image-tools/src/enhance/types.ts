import type { ImageProcessingMode, StageTimings } from "../core/types.js";

export interface EnhanceOptions {
  /** Unsharp mask strength (0..2). Default: 0.65 */
  sharpen?: number;
  /** Blur radius in pixels for unsharp mask (1..5). Default: 1.5 */
  radius?: number;
  /** Minimum luminance delta before sharpening applies (0..32) to protect smooth paper. Default: 4 */
  threshold?: number;
  /** Local contrast enhancement strength (0..1.5). Default: 0.35 */
  contrast?: number;
  /** Use CLAHE when OpenCV is available. Default: true */
  clahe?: boolean;
  /** Processing mode for standalone `enhanceImageFile`. */
  mode?: ImageProcessingMode;
}

export interface EnhanceMetadata {
  width: number;
  height: number;
  backend: "opencv" | "js";
  sharpenApplied: boolean;
  contrastApplied: boolean;
  timings: StageTimings;
}

export interface EnhanceResult {
  blob: Blob;
  metadata: EnhanceMetadata;
}
