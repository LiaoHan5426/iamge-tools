import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { defineConfig, viteEmptyBuiltinsPlugin } from "@internal/vite-config";
import type { Plugin } from "vite-plus";

const REQUIRED_ASSETS = [
  "index.js",
  "core.js",
  "correction.js",
  "enhance.js",
  "clean.js",
  "entry.html",
  "standard.worker.js",
  "low-memory.worker.js",
  "models/inference.onnx",
  "models/inference-webgl.onnx",
  "models/docaligner-lcnet100.onnx",
  "wasm/ort-wasm-simd-threaded.js",
  "wasm/ort-wasm-simd-threaded.wasm",
];

function ortWasmAssets(): Plugin {
  return {
    name: "image-tools:ort-wasm-assets",
    apply: "build",
    async generateBundle() {
      const require = createRequire(join(process.cwd(), "package.json"));
      const ortDist = dirname(require.resolve("onnxruntime-web/wasm"));
      this.emitFile({
        type: "asset",
        fileName: "wasm/ort-wasm-simd-threaded.js",
        source: await readFile(join(ortDist, "ort-wasm-simd-threaded.mjs")),
      });
      this.emitFile({
        type: "asset",
        fileName: "wasm/ort-wasm-simd-threaded.wasm",
        source: await readFile(join(ortDist, "ort-wasm-simd-threaded.wasm")),
      });
    },
  };
}

export default defineConfig(
  () => ({
    library: {
      emptyBuiltins: ["fs", "path", "crypto"],
      legacy: {
        stripGuardChunks: ["index.js", "core.js", "correction.js", "enhance.js", "clean.js"],
      },
      verifyAssets: REQUIRED_ASSETS,
    },
    vite: {
      publicDir: "assets",
      plugins: [ortWasmAssets()],
      resolve: {
        // Use external WASM loader (`ort.wasm.min.mjs`) instead of `ort.wasm.bundle.min.mjs`
        // so the 14.8MB WASM binary is emitted only once under `dist/wasm/`.
        conditions: ["onnxruntime-web-use-extern-wasm"],
      },
      build: {
        rolldownOptions: {
          input: {
            index: resolve("src/index.ts"),
            core: resolve("src/core/index.ts"),
            correction: resolve("src/correction/index.ts"),
            enhance: resolve("src/enhance/index.ts"),
            clean: resolve("src/clean/index.ts"),
            entry: resolve("entry.html"),
          },
          output: {
            entryFileNames: "[name].js",
            // The WebGL orientation chunk resolves `models/` from its own URL, so it must sit beside it.
            chunkFileNames: (chunk) =>
              chunk.moduleIds.some((id) =>
                id.replaceAll("\\", "/").endsWith("/orientation/webgl.ts"),
              )
                ? "[name]-[hash].js"
                : "chunks/[name]-[hash].js",
            assetFileNames: "[name][extname]",
          },
        },
      },
      worker: {
        plugins: () => [viteEmptyBuiltinsPlugin(["fs", "path", "crypto"])],
        rollupOptions: {
          output: {
            entryFileNames: "[name].js",
          },
        },
      },
    },
  }),
  "library",
);
