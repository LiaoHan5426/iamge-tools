import type { Env } from "onnxruntime-web/wasm";

export interface OrtEnvironment {
  env: {
    wasm: Pick<Env.WebAssemblyFlags, "numThreads" | "proxy" | "wasmPaths">;
  };
}

export interface ConfigureOrtOptions {
  /** Allow multi-threaded WASM when `crossOriginIsolated` is true. Defaults to `true`. */
  allowThreads?: boolean;
  /** Maximum WASM worker threads when multi-threading is available. Defaults to `4`. */
  maxThreads?: number;
}

/**
 * `logSeverityLevel` for WASM sessions. The Paddle-exported orientation model carries unused
 * initializers, and ORT's default warning level reports them via `console.error` on every load.
 * Real failures still reject `InferenceSession.create`.
 */
export const ORT_LOG_SEVERITY_ERROR = 3;

/** Resolve a file copied next to the built module without letting Vite rewrite the URL. */
export function assetUrl(moduleUrl: string, relativePath: string): string {
  return new URL(relativePath, new URL("./", moduleUrl)).href;
}

/**
 * Configure local WASM asset paths and optimal threading for ONNX Runtime Web 1.31+.
 * Multi-threaded WASM is automatically enabled only when `crossOriginIsolated` and
 * `SharedArrayBuffer` are available; otherwise safely stays at 1 thread.
 */
export function configureOrtWasmPaths(
  ort: OrtEnvironment,
  assetBaseUrl = "./",
  options: ConfigureOrtOptions = {},
): void {
  const { allowThreads = true, maxThreads = 4 } = options;
  const canThread =
    allowThreads &&
    typeof globalThis.crossOriginIsolated === "boolean" &&
    globalThis.crossOriginIsolated &&
    typeof SharedArrayBuffer !== "undefined";
  const hardware =
    typeof navigator !== "undefined" && typeof navigator.hardwareConcurrency === "number"
      ? navigator.hardwareConcurrency
      : 1;
  ort.env.wasm.numThreads = canThread ? Math.max(1, Math.min(maxThreads, hardware)) : 1;
  ort.env.wasm.proxy = false;

  const wasmBaseUrl = assetBaseUrl.endsWith("/")
    ? `${assetBaseUrl}wasm/`
    : new URL("./wasm/", assetBaseUrl).href;
  ort.env.wasm.wasmPaths = {
    mjs: `${wasmBaseUrl}ort-wasm-simd-threaded.js`,
    wasm: `${wasmBaseUrl}ort-wasm-simd-threaded.wasm`,
  };
}
