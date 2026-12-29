import type { ResolvedParams } from "../core/image-stats.js";
import type { ImageProcessingMode, StageTimings } from "../core/types.js";

export interface CleanParams {
  /** Normalize uneven lighting / yellow tint / shadows across paper background. */
  normalizeBackground: boolean;
  /** Blending strength of background normalization (0..1); 0 skips normalization. */
  backgroundStrength: number;
  /** Detect and remove isolated stains, specks, and dust spots on paper. */
  removeStains: boolean;
  /** Sensitivity for stain/speck detection (0..1). */
  stainSensitivity: number;
  /**
   * Maximum stain diameter in pixels of the processed image (1..40). Isolated dots up to this
   * size are erased, so values above the stroke width can also erase periods and decimal points.
   */
  maxStainSize: number;
  /** Salt-and-pepper / light dust denoise strength (0..1); runs with stain removal. */
  denoise: number;
}

/** Omitted fields are estimated from the image; set `auto: false` to use fixed defaults instead. */
export interface CleanOptions extends Partial<CleanParams> {
  /** Estimate omitted parameters from the image. Default: true */
  auto?: boolean;
  /** Processing mode for standalone `cleanImageFile`. */
  mode?: ImageProcessingMode;
}

export type ResolvedCleanParams = ResolvedParams<CleanParams>;

export interface CleanMetadata {
  width: number;
  height: number;
  backend: "opencv" | "js";
  backgroundNormalized: boolean;
  stainsCleaned: number;
  params: ResolvedCleanParams;
  timings: StageTimings;
}

export interface CleanResult {
  blob: Blob;
  metadata: CleanMetadata;
}
