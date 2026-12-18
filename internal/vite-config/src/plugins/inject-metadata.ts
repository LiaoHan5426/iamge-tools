import type { PluginOption } from "vite-plus";
import { readPackageJson } from "../utils/env.ts";

const pad = (value: number) => String(value).padStart(2, "0");

function formatBuildTime(date: Date): string {
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}:${pad(date.getSeconds())}`;
}

/**
 * Inject package and build metadata (`__APP_METADATA__` and `import.meta.env.VITE_APP_VERSION`).
 */
export async function viteMetadataPlugin(root = process.cwd()): Promise<PluginOption> {
  const pkg = await readPackageJson(root);
  const buildTime = formatBuildTime(new Date());

  return {
    name: "vite:inject-metadata",
    enforce: "post",
    config() {
      return {
        define: {
          __APP_METADATA__: JSON.stringify({
            name: pkg.name ?? "",
            version: pkg.version ?? "0.0.0",
            description: pkg.description ?? "",
            license: pkg.license ?? "",
            buildTime,
            dependencies: pkg.dependencies ?? {},
            devDependencies: pkg.devDependencies ?? {},
          }),
          "import.meta.env.VITE_APP_VERSION": JSON.stringify(pkg.version ?? "0.0.0"),
        },
      };
    },
  };
}
