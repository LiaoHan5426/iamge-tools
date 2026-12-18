import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { PluginOption } from "vite-plus";

/**
 * Verify that all required output files exist and are non-empty after the final build pass.
 */
export function viteVerifyAssetsPlugin(requiredFiles: string[]): PluginOption {
  return {
    name: "vite:verify-assets",
    apply: "build",
    async writeBundle(outputOptions, bundle) {
      if (Object.keys(bundle).some((name) => name.includes("-legacy"))) return;
      if (!outputOptions.dir) {
        this.error("vite:verify-assets requires a filesystem output directory");
      }
      for (const file of requiredFiles) {
        const info = await stat(join(outputOptions.dir, file));
        if (!info.isFile() || info.size === 0) {
          this.error(`Missing or empty build asset: ${file}`);
        }
      }
    },
  };
}
