import { readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, viteEmptyBuiltinsPlugin } from "@internal/vite-config";
import type { Plugin } from "vite-plus";

const playgroundDir = dirname(fileURLToPath(import.meta.url));
const libraryRootDir = resolve(playgroundDir, "../packages/image-tools");
const librarySrcDir = resolve(libraryRootDir, "src");
const libraryDistDir = resolve(libraryRootDir, "dist");
const libraryModelsDir = resolve(libraryRootDir, "assets/models");

function devLibraryRuntimeAssets(): Plugin {
  const require = createRequire(join(libraryRootDir, "package.json"));
  const ortDistDir = dirname(require.resolve("onnxruntime-web/wasm"));

  return {
    name: "playground:dev-library-runtime-assets",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use(async (req, res, next) => {
        const method = req.method ?? "GET";
        if (method !== "GET" && method !== "HEAD") {
          next();
          return;
        }
        const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
        let filePath: string | null = null;
        let contentType = "application/octet-stream";

        const modelMatch = /\/models\/([^/]+\.onnx)$/i.exec(urlPath);
        if (modelMatch) {
          filePath = join(libraryModelsDir, modelMatch[1]);
        } else if (urlPath.endsWith("/wasm/ort-wasm-simd-threaded.js")) {
          filePath = join(ortDistDir, "ort-wasm-simd-threaded.mjs");
          contentType = "text/javascript; charset=utf-8";
        } else if (urlPath.endsWith("/wasm/ort-wasm-simd-threaded.wasm")) {
          filePath = join(ortDistDir, "ort-wasm-simd-threaded.wasm");
          contentType = "application/wasm";
        }

        if (!filePath) {
          next();
          return;
        }

        try {
          const data = await readFile(filePath);
          res.statusCode = 200;
          res.setHeader("Content-Type", contentType);
          res.setHeader("Cache-Control", "no-store");
          res.setHeader("Content-Length", String(data.byteLength));
          res.end(method === "HEAD" ? undefined : data);
        } catch {
          next();
        }
      });
    },
  };
}

export default defineConfig((env) => {
  const isServe = env?.command === "serve";

  return {
    application: {
      emptyBuiltins: isServe ? ["fs", "path", "crypto"] : undefined,
      copyAssets: [
        {
          from: libraryDistDir,
          to: "imageTools",
          filter: (source) => !source.endsWith(".d.ts"),
          legacyPathRewrites: [
            {
              from: "../imageTools/index.js",
              to: "../imageTools/index-legacy.js",
            },
          ],
        },
      ],
      printInfoMap: {
        "Image Tools": isServe ? "source HMR (packages/image-tools/src)" : "playground",
      },
    },
    vite: isServe
      ? {
          plugins: [devLibraryRuntimeAssets()],
          resolve: {
            conditions: ["onnxruntime-web-use-extern-wasm"],
            alias: {
              "image-tools/core": resolve(librarySrcDir, "core/index.ts"),
              "image-tools/correction": resolve(librarySrcDir, "correction/index.ts"),
              "image-tools/enhance": resolve(librarySrcDir, "enhance/index.ts"),
              "image-tools/clean": resolve(librarySrcDir, "clean/index.ts"),
              "image-tools": resolve(librarySrcDir, "index.ts"),
            },
          },
          worker: {
            plugins: () => [viteEmptyBuiltinsPlugin(["fs", "path", "crypto"])],
          },
          optimizeDeps: {
            include: ["@techstark/opencv-js"],
            exclude: [
              "image-tools",
              "onnxruntime-web",
              "onnxruntime-web/wasm",
              "onnxruntime-web/webgl",
            ],
          },
        }
      : {
          build: {
            rolldownOptions: {
              external: ["image-tools"],
              output: {
                paths: {
                  "image-tools": "../imageTools/index.js",
                },
              },
            },
          },
        },
  };
}, "application");
