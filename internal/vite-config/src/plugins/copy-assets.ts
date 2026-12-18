import { cp } from "node:fs/promises";
import { resolve } from "node:path";
import type { PluginOption } from "vite-plus";
import type { CopyAssetsPluginOptions } from "../typing.ts";

/**
 * Copy external asset directories into the build output and optionally rewrite
 * external module specifiers inside `-legacy` chunks.
 */
export function viteCopyAssetsPlugin(items: CopyAssetsPluginOptions[]): PluginOption {
  let packageRoot = process.cwd();

  return {
    name: "vite:copy-assets",
    apply: "build",
    configResolved(config) {
      packageRoot = config.root;
    },
    generateBundle(_options, bundle) {
      for (const output of Object.values(bundle)) {
        if (output.type !== "chunk" || !output.fileName.includes("-legacy")) continue;
        for (const item of items) {
          for (const rewrite of item.legacyPathRewrites ?? []) {
            output.code = output.code.replaceAll(rewrite.from, rewrite.to);
          }
        }
      }
    },
    async writeBundle(outputOptions, bundle) {
      if (Object.keys(bundle).some((name) => name.includes("-legacy"))) return;
      if (!outputOptions.dir) {
        this.error("vite:copy-assets requires a filesystem output directory");
      }
      for (const item of items) {
        const source = resolve(packageRoot, item.from);
        const destination = resolve(outputOptions.dir, item.to);
        await cp(source, destination, {
          recursive: true,
          filter: item.filter,
        });
      }
    },
  };
}
