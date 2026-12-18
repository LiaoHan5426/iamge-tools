import type {
  ImageCorrectionClient,
  ImageCorrectionOptions,
  ImageCorrectionResult,
  OrientationPrediction,
} from "./types.js";

export interface CanvasOptions extends ImageCorrectionOptions {
  fallbackReason?: string;
  rotation?: number;
  mimeType?: string;
}

export type BrowserScope = Window &
  typeof globalThis & {
    webkitURL?: typeof URL;
    imageCorrectionCompat: Pick<
      ImageCorrectionClient,
      "browserImageCorrectionCapability" | "correctImageFile"
    >;
    imageCorrectionV11Core: {
      process(image: HTMLImageElement, options: CanvasOptions): Promise<ImageCorrectionResult>;
      refineDirection(
        image: HTMLImageElement,
        predict: (source: HTMLImageElement | HTMLCanvasElement) => Promise<OrientationPrediction>,
      ): Promise<OrientationPrediction>;
    };
  };
