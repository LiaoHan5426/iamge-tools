import type { ResolvedParams } from "../core/image-stats.js";
import type { ImageProcessingMode, StageTimings } from "../core/types.js";

export interface EnhanceParams {
  /** Unsharp mask strength (0..2); 0 skips sharpening. */
  sharpen: number;
  /** Blur radius in pixels for unsharp mask (0.5..6). */
  radius: number;
  /** Minimum luminance delta before sharpening applies (0..64); keeps paper grain and noise flat. */
  threshold: number;
  /** Local contrast enhancement strength (0..1.5); 0 skips contrast. */
  contrast: number;
  /** Use CLAHE when OpenCV is available; otherwise a global percentile stretch. */
  clahe: boolean;
}

/** Omitted fields are estimated from the image; set `auto: false` to use fixed defaults instead. */
export interface EnhanceOptions extends Partial<EnhanceParams> {
  /** Estimate omitted parameters from the image. Default: true */
  auto?: boolean;
  /** Processing mode for standalone `enhanceImageFile`. */
  mode?: ImageProcessingMode;
}

export type ResolvedEnhanceParams = ResolvedParams<EnhanceParams>;

export interface EnhanceMetadata {
  width: number;
  height: number;
  backend: "opencv" | "js";
  sharpenApplied: boolean;
  contrastApplied: boolean;
  params: ResolvedEnhanceParams;
  timings: StageTimings;
}

export interface EnhanceResult {
  blob: Blob;
  metadata: EnhanceMetadata;
}
