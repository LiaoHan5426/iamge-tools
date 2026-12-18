import type { Env } from "onnxruntime-web/wasm";

interface OrtEnvironment {
  env: { wasm: Pick<Env.WebAssemblyFlags, "numThreads" | "proxy" | "wasmPaths"> };
}

/** Resolve a file copied next to the built module without letting Vite rewrite the URL. */
export function assetUrl(moduleUrl: string, relativePath: string) {
  return new URL(relativePath, new URL("./", moduleUrl)).href;
}

/**
 * 为 ONNX Runtime Web 的 WASM 后端配置本地静态资源路径。
 */
export function configureOrtWasmPaths(ort: OrtEnvironment, assetBaseUrl = "./"): void {
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.proxy = false;
  // Resolve the module directory here so Vite cannot rewrite './' to index.js.
  const wasmBaseUrl = assetBaseUrl.endsWith("/")
    ? `${assetBaseUrl}wasm/`
    : new URL("./wasm/", assetBaseUrl).href;
  ort.env.wasm.wasmPaths = {
    mjs: `${wasmBaseUrl}ort-wasm-simd-threaded.js`,
    wasm: `${wasmBaseUrl}ort-wasm-simd-threaded.wasm`,
  };
}
