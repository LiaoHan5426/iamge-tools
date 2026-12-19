import {
  browserImageCorrectionCapability,
  correctImageFile,
  disposeImageCorrectionWorker,
  warmupImageCorrectionWorker,
} from "./correction/client.js";
import type { ImageCorrectionClient } from "./correction/types.js";

const client: ImageCorrectionClient = {
  browserImageCorrectionCapability,
  correctImageFile,
  warmupImageCorrectionWorker,
  disposeImageCorrectionWorker,
};

if (typeof window !== "undefined") {
  window.imageCorrectionClient = client;
  if (typeof window.registerImageCorrectionClient === "function") {
    window.registerImageCorrectionClient(client);
  }
}

export * from "./clean/index.js";
export * from "./core/index.js";
export { processImageFile, type ImagePipelineOptions } from "./core/pipeline.js";
export * from "./correction/index.js";
export * from "./enhance/index.js";
