import { readdir, readFile, writeFile } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { brotliCompress, constants as zlibConstants, gzip } from "node:zlib";
import type { PluginOption } from "vite-plus";
import type { CompressPluginOptions } from "../typing.ts";

const gzipAsync = promisify(gzip);
const brotliAsync = promisify(brotliCompress);

const DEFAULT_EXTENSIONS = [".js", ".mjs", ".css", ".html", ".svg", ".json", ".wasm"];

async function walkFiles(dir: string, files: string[]): Promise<void> {
  const dirents = await readdir(dir, { withFileTypes: true });
  for (const dirent of dirents) {
    const fullPath = join(dir, dirent.name);
    if (dirent.isDirectory()) {
      await walkFiles(fullPath, files);
    } else if (dirent.isFile()) {
      files.push(fullPath);
    }
  }
}

/**
 * Emit `.gz` and/or `.br` pre-compressed assets beside built files using Node's built-in `node:zlib`.
 */
export function viteCompressPlugin(options: CompressPluginOptions = {}): PluginOption {
  const { types = ["gzip"], threshold = 1024, extensions = DEFAULT_EXTENSIONS } = options;
  const extSet = new Set(extensions.map((ext) => ext.toLowerCase()));
  let outDir = "dist";

  return {
    name: "vite:compress",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      outDir = resolve(config.root, config.build.outDir || "dist");
    },
    closeBundle: {
      order: "post",
      async handler() {
        const files: string[] = [];
        await walkFiles(outDir, files);

        await Promise.all(
          files.map(async (filePath) => {
            if (!extSet.has(extname(filePath).toLowerCase())) return;
            const source = await readFile(filePath);
            if (source.byteLength < threshold) return;

            if (types.includes("gzip")) {
              const compressed = await gzipAsync(source, { level: 9 });
              await writeFile(`${filePath}.gz`, compressed);
            }
            if (types.includes("brotli")) {
              const compressed = await brotliAsync(source, {
                params: { [zlibConstants.BROTLI_PARAM_QUALITY]: 11 },
              });
              await writeFile(`${filePath}.br`, compressed);
            }
          }),
        );
      },
    },
  };
}
