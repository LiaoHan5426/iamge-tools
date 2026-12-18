const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 9, 1, 7, 0, 65, 0, 253, 15, 26,
  11,
]);

export function getImageCorrectionCapability(scope = globalThis) {
  const missing = [];
  let simdSupported = false;
  if (typeof scope.Worker !== "function") missing.push("Worker");
  if (scope.WebAssembly && typeof scope.WebAssembly.validate === "function") {
    simdSupported = scope.WebAssembly.validate(SIMD_PROBE);
  }
  if (typeof scope.createImageBitmap !== "function") missing.push("createImageBitmap");
  if (
    typeof scope.OffscreenCanvas !== "function" ||
    typeof scope.OffscreenCanvas.prototype.convertToBlob !== "function"
  )
    missing.push("OffscreenCanvas");
  if (
    (typeof scope.Blob !== "function" || typeof scope.Blob.prototype.arrayBuffer !== "function") &&
    typeof scope.FileReader !== "function"
  )
    missing.push("Blob.arrayBuffer / FileReader");
  return {
    supported: missing.length === 0,
    simdSupported,
    reason: missing.length ? `浏览器缺少 ${missing.join("、")}` : "",
  };
}
