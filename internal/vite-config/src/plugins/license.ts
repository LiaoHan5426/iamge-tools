import { EOL } from "node:os";
import type { PluginOption } from "vite-plus";
import type { LicensePluginOptions } from "../typing.ts";
import { readPackageJson } from "../utils/env.ts";

/**
 * Prepend a license / build header banner to emitted entry chunks.
 */
export async function viteLicensePlugin(
  options: LicensePluginOptions = {},
  root = process.cwd(),
): Promise<PluginOption> {
  const pkg = await readPackageJson(root);
  const date = new Date().toISOString().slice(0, 10);
  const defaultBanner = [
    "/*!",
    ` * ${pkg.name ?? "package"}`,
    ` * Version: ${pkg.version ?? "0.0.0"}`,
    ...(pkg.license ? [` * License: ${pkg.license}`] : []),
    ...(pkg.description ? [` * Description: ${pkg.description}`] : []),
    ` * Build Date: ${date}`,
    " */",
  ].join(EOL);

  const banner = (options.banner ?? defaultBanner).trim();

  return {
    name: "vite:license",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type !== "chunk" || !output.isEntry) continue;
          output.code = `${banner}${EOL}${output.code}`;
        }
      },
    },
  };
}
