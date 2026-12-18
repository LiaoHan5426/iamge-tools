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
    const message = error && error.message ? error.message : String(error);
    if (!/imageOrientation|ImageOrientation/i.test(message)) throw error;
    return createBitmap(blob);
  }
}
