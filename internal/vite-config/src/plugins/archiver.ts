import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join, relative, resolve } from "node:path";
import { zip, type Zippable } from "fflate";
import type { PluginOption } from "vite-plus";
import type { ArchiverPluginOptions } from "../typing.ts";

async function collectFiles(rootDir: string, currentDir: string, entries: Zippable): Promise<void> {
  const dirents = await readdir(currentDir, { withFileTypes: true });
  for (const dirent of dirents) {
    const fullPath = join(currentDir, dirent.name);
    if (dirent.isDirectory()) {
      await collectFiles(rootDir, fullPath, entries);
    } else if (dirent.isFile()) {
      const zipPath = relative(rootDir, fullPath).replaceAll("\\", "/");
      entries[zipPath] = new Uint8Array(await readFile(fullPath));
    }
  }
}

async function zipFolder(folderPath: string, outputPath: string): Promise<number> {
  const entries: Zippable = {};
  await collectFiles(folderPath, folderPath, entries);

  const zipped = await new Promise<Uint8Array>((resolveZip, rejectZip) => {
    zip(entries, { level: 9 }, (error, data) => {
      if (error) rejectZip(error);
      else resolveZip(data);
    });
  });

  await writeFile(outputPath, zipped);
  return zipped.byteLength;
}

/**
 * Archive the production build output directory into a `.zip` file.
 * Modeled after vue-vben-admin's `vite:archiver` plugin with watch-mode protection.
 */
export function viteArchiverPlugin(options: ArchiverPluginOptions = {}): PluginOption {
  let isWatchMode = false;
  let folderToZip = "dist";
  let packageRoot = process.cwd();

  return {
    name: "vite:archiver",
    apply: "build",
    enforce: "post",
    configResolved(config) {
      isWatchMode = Boolean(config.build.watch);
      packageRoot = config.root;
      folderToZip = resolve(config.root, config.build.outDir || "dist");
    },
    closeBundle: {
      order: "post",
      async handler() {
        const { name = "dist", outputDir = "." } = options;
        const zipOutputDir = resolve(packageRoot, outputDir);
        const zipOutputPath = join(zipOutputDir, `${name}.zip`);

        try {
          await mkdir(zipOutputDir, { recursive: true });
          const bytes = await zipFolder(folderToZip, zipOutputPath);
          console.warn(`[vite:archiver] Created ${zipOutputPath} (${bytes} bytes)`);
        } catch (error) {
          if (isWatchMode) {
            console.error("[vite:archiver] Error zipping folder:", error);
            return;
          }
          throw error;
        }
      },
    },
  };
}
