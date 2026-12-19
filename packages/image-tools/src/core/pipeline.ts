import type { CleanOptions } from "../clean/types.js";
import { correctImageFile } from "../correction/client.js";
import type {
  ImageCorrectionOptions,
  ImageCorrectionResult,
  ImageCorrectionTools,
  OrientationStrategy,
} from "../correction/types.js";
import type { EnhanceOptions } from "../enhance/types.js";
import type { ImageProcessingMode } from "./types.js";

export interface ImagePipelineOptions {
  /** Execution mode: auto | standard | low-memory | compatibility. */
  mode?: ImageProcessingMode;
  /** Document correction step. Pass `false` to skip geometry/orientation/crop. */
  correction?:
    | false
    | {
        orientation?: boolean;
        orientationStrategy?: OrientationStrategy;
        deskew?: boolean;
        crop?: boolean;
        tools?: ImageCorrectionTools;
        segmentation?: boolean | import("../correction/types.js").DocumentSegmentationOptions;
      };
  /** Background lighting normalization & stain removal step. */
  clean?: CleanOptions | false;
  /** Clarity / sharpen / CLAHE contrast enhancement step. */
  enhance?: EnhanceOptions | false;
}

/**
 * Unified zero-reencode image processing pipeline:
 * Correction -> Stain/Background Cleanup -> Clarity Enhancement in a single decode/encode pass.
 */
export function processImageFile(
  file: Blob,
  options: ImagePipelineOptions = {},
): Promise<ImageCorrectionResult> {
  const corr = options.correction;
  const correctionDisabled = corr === false;
  const corrOpts: ImageCorrectionOptions = {
    mode: options.mode || "auto",
    orientation: correctionDisabled ? false : corr?.orientation,
    orientationStrategy: correctionDisabled ? undefined : corr?.orientationStrategy,
    deskew: correctionDisabled ? false : corr?.deskew,
    crop: correctionDisabled ? false : corr?.crop,
    tools: correctionDisabled ? undefined : corr?.tools,
    segmentation: correctionDisabled ? false : corr?.segmentation,
    clean: options.clean || false,
    enhance: options.enhance || false,
  };
  return correctImageFile(file, corrOpts);
}
