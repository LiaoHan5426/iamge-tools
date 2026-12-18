import {
  browserImageCorrectionCapability,
  correctImageFile,
  disposeImageCorrectionWorker,
} from "./imageCorrectionClient.js";

const client = {
  browserImageCorrectionCapability,
  correctImageFile,
  disposeImageCorrectionWorker,
};
window.imageCorrectionClient = client;
if (typeof window.registerImageCorrectionClient === "function") {
  window.registerImageCorrectionClient(client);
}

export { browserImageCorrectionCapability, correctImageFile, disposeImageCorrectionWorker };
export type * from "./types.js";
