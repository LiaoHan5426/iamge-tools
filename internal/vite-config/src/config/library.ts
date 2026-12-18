import {
  defineConfig as defineViteConfig,
  mergeConfig,
  type ConfigEnv,
  type UserConfig,
} from "vite-plus";
import { loadLibraryPlugins } from "../plugins/index.ts";
import type { DefineLibraryOptions } from "../typing.ts";
import { loadAndConvertEnv } from "../utils/env.ts";
import { getCommonConfig } from "./common.ts";

export function defineLibraryConfig(userConfigPromise?: DefineLibraryOptions) {
  return defineViteConfig(async (config: ConfigEnv) => {
    const options = await userConfigPromise?.(config);
    const { command, mode } = config;
    const { library = {}, vite = {} } = options ?? {};
    const root = library.packageRoot ?? process.cwd();
    const isBuild = command === "build";
    const envConfig = loadAndConvertEnv(mode, root);

    const plugins = await loadLibraryPlugins({
      archiver: envConfig.archiver,
      compress: envConfig.compress,
      compressTypes: envConfig.compressTypes,
      env: envConfig.raw,
      injectMetadata: true,
      isBuild,
      legacy: true,
      mode,
      ...library,
    });

    const libraryConfig: UserConfig = {
      base: envConfig.base,
      build: {
        modulePreload: false,
        rolldownOptions: {
          preserveEntrySignatures: "exports-only",
        },
      },
      plugins,
    };

    const mergedCommonConfig = mergeConfig(getCommonConfig(), libraryConfig);
    return mergeConfig(mergedCommonConfig, vite);
  });
}
