import type { ConfigEnv, PluginOption, UserConfig, ViteUserConfigFnPromise } from "vite-plus";

export interface LegacyPluginOptions {
  /** Browserslist targets passed to `@vitejs/plugin-legacy`. */
  targets?: string[];
  /** Inject modern polyfills for browsers that support native ESM. */
  modernPolyfills?: boolean;
  /** Strip the plugin-legacy modern guard from worker chunks so classic/module workers execute cleanly. */
  stripWorkerGuard?: boolean;
  /** Exact chunk fileNames (such as library ESM entries) that should not carry `__vite_legacy_guard`. */
  stripGuardChunks?: string[];
}

export interface CopyAssetsPluginOptions {
  /** Source file or directory path (absolute or relative to package root). */
  from: string;
  /** Destination path relative to build output directory (`outDir`). */
  to: string;
  /** Optional filter predicate passed to `fs.cp`. */
  filter?: (source: string) => boolean;
  /** Optional specifier rewrites applied inside `-legacy` chunks. */
  legacyPathRewrites?: Array<{ from: string; to: string }>;
}

export interface PrintPluginOptions {
  /** Extra key/value lines printed beneath Vite dev server URLs. */
  infoMap?: Record<string, string | undefined>;
}

export interface ConditionPlugin {
  condition?: boolean;
  plugins: () => PluginOption[] | PromiseLike<PluginOption[]>;
}

export interface CommonPluginOptions {
  /** Enable `@vitejs/plugin-legacy` browser compatibility output. Defaults to `true`. */
  legacy?: boolean | LegacyPluginOptions;
  /** Node built-in module names to stub with empty exports in browser bundles. */
  emptyBuiltins?: string[];
  /** Copy static directories into the build output directory after bundling. */
  copyAssets?: CopyAssetsPluginOptions[];
  /** Verify required relative paths exist and are non-empty after build. */
  verifyAssets?: string[];
  /** Whether Vite is running a production build. */
  isBuild?: boolean;
}

export interface ApplicationPluginOptions extends CommonPluginOptions {
  /** Enable `@vitejs/plugin-vue`. Defaults to `true`. */
  vue?: boolean;
  /** Print extra startup info in dev server mode. Defaults to `!isBuild`. */
  print?: boolean;
  /** Extra startup info map for `vitePrintPlugin`. */
  printInfoMap?: PrintPluginOptions["infoMap"];
}

export interface LibraryPluginOptions extends CommonPluginOptions {
  /** Package root directory used to load env files. */
  packageRoot?: string;
}

export type DefineApplicationOptions = (config?: ConfigEnv) =>
  | Promise<{
      application?: ApplicationPluginOptions;
      vite?: UserConfig;
    }>
  | {
      application?: ApplicationPluginOptions;
      vite?: UserConfig;
    };

export type DefineLibraryOptions = (config?: ConfigEnv) =>
  | Promise<{
      library?: LibraryPluginOptions;
      vite?: UserConfig;
    }>
  | {
      library?: LibraryPluginOptions;
      vite?: UserConfig;
    };

export type DefineConfig = DefineApplicationOptions | DefineLibraryOptions;
export type CustomViteConfig = ViteUserConfigFnPromise | UserConfig;
