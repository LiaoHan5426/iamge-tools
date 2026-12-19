import type { ImageProcessingMode, StageTimings } from "../core/types.js";

export interface CleanOptions {
  /** Normalize uneven lighting / yellow tint / shadows across paper background. Default: true */
  normalizeBackground?: boolean;
  /** Blending strength of background normalization (0..1). Default: 0.7 */
  backgroundStrength?: number;
  /** Detect and remove isolated stains, specks, and dust spots on paper. Default: true */
  removeStains?: boolean;
  /** Sensitivity for stain/speck detection (0..1). Default: 0.5 */
  stainSensitivity?: number;
  /** Maximum diameter (px on analysis scale) of isolated stains to clean (4..40). Default: 18 */
  maxStainSize?: number;
  /** Salt-and-pepper / light dust denoise strength (0..1). Default: 0.25 */
  denoise?: number;
  /** Processing mode for standalone `cleanImageFile`. */
  mode?: ImageProcessingMode;
}

export interface CleanMetadata {
  width: number;
  height: number;
  backend: "opencv" | "js";
  backgroundNormalized: boolean;
  stainsCleaned: number;
  timings: StageTimings;
}

export interface CleanResult {
  blob: Blob;
  metadata: CleanMetadata;
}
