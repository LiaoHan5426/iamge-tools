import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { defineConfig } from "@internal/vite-config";
import type { Plugin } from "vite-plus";

const REQUIRED_ASSETS = [
  "index.js",
  "entry.html",
  "imageCorrectionBootstrap.js",
  "imageCorrection.worker.js",
  "imageCorrectionLowMemory.worker.js",
  "models/inference.onnx",
  "models/inference-webgl.onnx",
  "wasm/ort-wasm-simd-threaded.js",
  "wasm/ort-wasm-simd-threaded.wasm",
];

function ortWasmAssets(): Plugin {
  return {
    name: "image-correction:ort-wasm-assets",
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
        stripGuardChunks: ["index.js", "imageCorrectionBootstrap.js"],
      },
      verifyAssets: REQUIRED_ASSETS,
    },
    vite: {
      publicDir: "assets",
      plugins: [ortWasmAssets()],
      build: {
        rolldownOptions: {
          input: {
            index: resolve("src/index.ts"),
            imageCorrectionBootstrap: resolve("src/imageCorrectionBootstrap.ts"),
            entry: resolve("entry.html"),
          },
          output: {
            entryFileNames: "[name].js",
            chunkFileNames: "[name].js",
            assetFileNames: "[name][extname]",
          },
        },
      },
      worker: {
        rollupOptions: {
          output: {
            entryFileNames: "[name].js",
          },
        },
      },
      run: {
        tasks: {
          stub: {
            command: "vp build && tsc --emitDeclarationOnly",
            cache: true,
          },
        },
      },
    },
  }),
  "library",
);
