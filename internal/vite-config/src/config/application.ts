import {
  defineConfig as defineViteConfig,
  mergeConfig,
  type ConfigEnv,
  type UserConfig,
} from "vite-plus";
import { loadApplicationPlugins } from "../plugins/index.ts";
import type { DefineApplicationOptions } from "../typing.ts";
import { loadAndConvertEnv } from "../utils/env.ts";
import { getCommonConfig } from "./common.ts";

export function defineApplicationConfig(userConfigPromise?: DefineApplicationOptions) {
  return defineViteConfig(async (config: ConfigEnv) => {
    const options = await userConfigPromise?.(config);
    const { command, mode } = config;
    const { application = {}, vite = {} } = options ?? {};
    const root = process.cwd();
    const isBuild = command === "build";
    const envConfig = loadAndConvertEnv(mode, root);

    const plugins = await loadApplicationPlugins({
      archiver: envConfig.archiver,
      compress: envConfig.compress,
      compressTypes: envConfig.compressTypes,
      env: envConfig.raw,
      injectMetadata: true,
      isBuild,
      legacy: true,
      mode,
      print: !isBuild,
      vue: true,
      ...application,
    });

    const applicationConfig: UserConfig = {
      base: envConfig.base,
      plugins,
      server: {
        host: envConfig.devHost,
        port: envConfig.port,
      },
    };

    const mergedCommonConfig = mergeConfig(getCommonConfig(), applicationConfig);
    return mergeConfig(mergedCommonConfig, vite);
  });
}
