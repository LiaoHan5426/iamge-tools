// @ts-expect-error -- Virtual IE11 polyfills injected by viteEs5CompatPlugin during legacy build.
import "virtual:ie11-polyfills";
import { applyCleanToSurface, cleanImageFile } from "../clean/index.js";
import type { CleanOptions } from "../clean/types.js";
import type { ImagePipelineOptions } from "../core/pipeline.js";
import { canvasToBlob } from "../core/surface.js";
import { compatImageCorrectionCapability, correctImageFileCompat } from "../correction/compat.js";
import { cropBounds } from "../correction/crop/bounds.js";
import { cleanThinEdges, paintFramePadding } from "../correction/crop/edge-cleanup.js";
import { scanDocument } from "../correction/geometry/scanner.js";
import type {
  ImageCorrectionClient,
  ImageCorrectionOptions,
  ImageCorrectionResult,
} from "../correction/types.js";
import { applyEnhanceToSurface, enhanceImageFile } from "../enhance/index.js";
import type { EnhanceOptions } from "../enhance/types.js";

function processImageFileCompat(
  file: Blob,
  options: ImagePipelineOptions = {},
): Promise<ImageCorrectionResult> {
  const corr = options.correction;
  const correctionDisabled = corr === false;
  return correctImageFileCompat(file, {
    mode: "compatibility",
    orientation: correctionDisabled ? false : corr?.orientation,
    orientationStrategy: correctionDisabled ? undefined : corr?.orientationStrategy,
    deskew: correctionDisabled ? false : corr?.deskew,
    crop: correctionDisabled ? false : corr?.crop,
    tools: correctionDisabled ? undefined : corr?.tools,
    clean: options.clean || false,
    enhance: options.enhance || false,
    diagnostics: options.diagnostics,
  });
}

export interface LegacyImageToolsGlobal {
  browserImageCorrectionCapability: typeof compatImageCorrectionCapability;
  correctImageFile: (
    file: Blob,
    options?: ImageCorrectionOptions,
  ) => ReturnType<typeof correctImageFileCompat>;
  processImageFile: typeof processImageFileCompat;
  enhanceImageFile: (file: Blob, options?: EnhanceOptions) => ReturnType<typeof enhanceImageFile>;
  cleanImageFile: (file: Blob, options?: CleanOptions) => ReturnType<typeof cleanImageFile>;
  disposeImageCorrectionWorker: () => void;
  applyEnhanceToSurface: typeof applyEnhanceToSurface;
  applyCleanToSurface: typeof applyCleanToSurface;
  scanDocument: typeof scanDocument;
  cropBounds: typeof cropBounds;
  paintFramePadding: typeof paintFramePadding;
  cleanThinEdges: typeof cleanThinEdges;
  canvasToBlob: typeof canvasToBlob;
}

const disposeNoop = () => {
  // No worker to dispose in the IE11/legacy Canvas-only bundle.
};

const client: ImageCorrectionClient = {
  browserImageCorrectionCapability: compatImageCorrectionCapability,
  correctImageFile: (file: Blob, options?: ImageCorrectionOptions) =>
    correctImageFileCompat(file, options),
  disposeImageCorrectionWorker: disposeNoop,
};

const api: LegacyImageToolsGlobal = {
  browserImageCorrectionCapability: compatImageCorrectionCapability,
  correctImageFile: client.correctImageFile,
  processImageFile: processImageFileCompat,
  enhanceImageFile: (file: Blob, options?: EnhanceOptions) => enhanceImageFile(file, options),
  cleanImageFile: (file: Blob, options?: CleanOptions) => cleanImageFile(file, options),
  disposeImageCorrectionWorker: disposeNoop,
  applyEnhanceToSurface,
  applyCleanToSurface,
  scanDocument,
  cropBounds,
  paintFramePadding,
  cleanThinEdges,
  canvasToBlob,
};

if (typeof window !== "undefined") {
  const win = window as Window & { ImageTools?: LegacyImageToolsGlobal };
  win.ImageTools = api;
  win.imageCorrectionClient = client;
  if (typeof win.registerImageCorrectionClient === "function") {
    win.registerImageCorrectionClient(client);
  }
}

export {
  applyCleanToSurface,
  applyEnhanceToSurface,
  canvasToBlob,
  cleanImageFile,
  cleanThinEdges,
  compatImageCorrectionCapability as browserImageCorrectionCapability,
  correctImageFileCompat as correctImageFile,
  cropBounds,
  disposeNoop as disposeImageCorrectionWorker,
  enhanceImageFile,
  paintFramePadding,
  processImageFileCompat as processImageFile,
  scanDocument,
};
