import type { PluginOption } from "vite-plus";
import type { PrintPluginOptions } from "../typing.ts";

/**
 * Print extra project links or build info under the Vite dev server URL banner.
 */
export function vitePrintPlugin(options: PrintPluginOptions = {}): PluginOption {
  const { infoMap = {} } = options;

  return {
    name: "vite:print-info",
    enforce: "pre",
    configureServer(server) {
      const originalPrintUrls = server.printUrls.bind(server);
      server.printUrls = () => {
        originalPrintUrls();
        for (const [key, value] of Object.entries(infoMap)) {
          if (value === undefined) continue;
          console.warn(`  ➜  ${key}: ${value}`);
        }
      };
    },
  };
}
