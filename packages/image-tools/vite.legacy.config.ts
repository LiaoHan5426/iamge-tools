import { resolve } from "node:path";
import { viteEs5CompatPlugin, viteVerifyAssetsPlugin } from "@internal/vite-config";
import { defineConfig } from "vite-plus";

/**
 * Standalone ES5 IIFE bundle for IE11 and legacy `<script src="...">` pages.
 * Bundles only the pure-Canvas compatibility engine (no Worker / WASM / ORT / OpenCV)
 * and downlevels the final chunk to genuine ES5 via Babel (`ie >= 11`).
 */
export default defineConfig({
  publicDir: false,
  plugins: [viteEs5CompatPlugin(["ie >= 11"]), viteVerifyAssetsPlugin(["image-tools.compat.js"])],
  build: {
    emptyOutDir: false,
    outDir: "dist/legacy",
    minify: "terser",
    terserOptions: {
      ecma: 5,
      safari10: true,
      ie8: false,
    },
    lib: {
      entry: resolve("src/legacy/browser-entry.ts"),
      name: "ImageTools",
      formats: ["iife"],
      fileName: () => "image-tools.compat.js",
    },
  },
});
