import { existsSync } from "node:fs";
import { join } from "node:path";
import type { CustomViteConfig, DefineConfig } from "../typing.ts";
import { defineApplicationConfig } from "./application.ts";
import { defineLibraryConfig } from "./library.ts";

export * from "./application.ts";
export * from "./common.ts";
export * from "./library.ts";

export function defineConfig(
  userConfigPromise?: DefineConfig,
  type: "application" | "auto" | "library" = "auto",
): CustomViteConfig {
  let projectType = type;

  // Auto-detect application vs library by presence of index.html, matching vue-vben-admin.
  if (projectType === "auto") {
    const htmlPath = join(process.cwd(), "index.html");
    projectType = existsSync(htmlPath) ? "application" : "library";
  }

  switch (projectType) {
    case "application": {
      return defineApplicationConfig(userConfigPromise);
    }
    case "library": {
      return defineLibraryConfig(userConfigPromise);
    }
    default: {
      throw new Error(`Unsupported project type: ${String(projectType)}`);
    }
  }
}
