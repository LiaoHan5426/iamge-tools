export async function decodeImageBitmapRaw(
  blob: Blob,
  createBitmap: (
    source: Blob,
    options?: ImageBitmapOptions,
  ) => Promise<ImageBitmap> = createImageBitmap,
): Promise<ImageBitmap> {
  try {
    return await createBitmap(blob, { imageOrientation: "none" });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (!/imageOrientation|ImageOrientation/i.test(message)) throw error;
    return createBitmap(blob);
  }
}

interface LegacyUrlWindow {
  URL?: typeof URL;
  webkitURL?: typeof URL;
  FileReader?: typeof FileReader;
}

/**
 * Decode a Blob/File into an HTMLImageElement, compatible with legacy browsers and IE11.
 */
export function decodeHtmlImage(file: Blob): Promise<HTMLImageElement> {
  const scope = (typeof window !== "undefined" ? window : globalThis) as unknown as LegacyUrlWindow;
  return new Promise<HTMLImageElement>((resolve, reject) => {
    const urlApi = scope.URL || scope.webkitURL;
    const image = new Image();
    let objectUrl: string | null = null;

    const release = () => {
      if (objectUrl && urlApi && typeof urlApi.revokeObjectURL === "function") {
        urlApi.revokeObjectURL(objectUrl);
        objectUrl = null;
      }
    };

    const fail = () => {
      release();
      reject(new Error("图片解码失败"));
    };

    const readViaFileReader = () => {
      release();
      if (!scope.FileReader) {
        fail();
        return;
      }
      const reader = new scope.FileReader();
      image.removeEventListener("error", readViaFileReader);
      image.addEventListener("error", fail);
      reader.addEventListener("load", () => {
        image.src = String(reader.result || "");
      });
      reader.addEventListener("error", fail);
      reader.addEventListener("abort", fail);
      reader.readAsDataURL(file);
    };

    image.addEventListener("load", () => {
      release();
      resolve(image);
    });

    if (urlApi && typeof urlApi.createObjectURL === "function") {
      try {
        objectUrl = urlApi.createObjectURL(file);
        image.addEventListener("error", readViaFileReader);
        image.src = objectUrl;
      } catch {
        readViaFileReader();
      }
    } else {
      readViaFileReader();
    }
  });
}
