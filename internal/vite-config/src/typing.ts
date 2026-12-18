import type { ConfigEnv, PluginOption, UserConfig, ViteUserConfigFnPromise } from "vite-plus";

export interface LegacyPluginOptions {
  /** Browserslist targets passed to `@vitejs/plugin-legacy`. */
  targets?: string[];
  /** Inject modern polyfills for browsers that support native ESM. */
  modernPolyfills?: boolean;
  /** Strip the plugin-legacy modern guard from worker chunks so classic/module workers execute cleanly. */
  stripWorkerGuard?: boolean;
  /** Exact chunk fileNames (such as library ESM entries) that should not carry `__vite_legacy_guard` (`import("_")`). */
  stripGuardChunks?: string[];
}

export interface ArchiverPluginOptions {
  /** Output archive base name (without `.zip`). Defaults to `"dist"`. */
  name?: string;
  /** Directory to write the `.zip` archive into (relative to package root). Defaults to `"."`. */
  outputDir?: string;
}

export interface CompressPluginOptions {
  /** Compression algorithms to emit alongside build outputs. */
  types?: ("brotli" | "gzip")[];
  /** Minimum uncompressed byte size before writing compressed siblings. Defaults to 1024. */
  threshold?: number;
  /** File extensions eligible for pre-compression. */
  extensions?: string[];
}

export interface CopyAssetsPluginOptions {
  /** Source file or directory path (absolute or relative to package root). */
  from: string;
  /** Destination path relative to build output directory (`outDir`). */
  to: string;
  /** Optional filter predicate passed to `fs.cp`. */
  filter?: (source: string) => boolean;
  /** Optional specifier rewrites applied inside `-legacy` chunks (e.g. pointing legacy app chunks at a legacy library entry). */
  legacyPathRewrites?: Array<{ from: string; to: string }>;
}

export interface PrintPluginOptions {
  /** Extra key/value lines printed beneath Vite dev server URLs. */
  infoMap?: Record<string, string | undefined>;
}

export interface LicensePluginOptions {
  /** Custom license/banner header prepended to built entry chunks. */
  banner?: string;
}

export interface ConditionPlugin {
  condition?: boolean;
  plugins: () => PluginOption[] | PromiseLike<PluginOption[]>;
}

export interface CommonPluginOptions {
  /** Enable `@vitejs/plugin-legacy` browser compatibility output. Defaults to `true`. */
  legacy?: boolean | LegacyPluginOptions;
  /** Inject build metadata (`__APP_METADATA__` and `import.meta.env.VITE_APP_VERSION`). Defaults to `true`. */
  injectMetadata?: boolean;
  /** Prepend a copyright/version banner to built entry chunks. Defaults to `false`. */
  license?: boolean | LicensePluginOptions;
  /** Node built-in module names to stub with empty exports in browser bundles. */
  emptyBuiltins?: string[];
  /** Copy static directories into the build output directory after bundling. */
  copyAssets?: CopyAssetsPluginOptions[];
  /** Verify required relative paths exist and are non-empty after build. */
  verifyAssets?: string[];
  /** Emit `.gz` / `.br` pre-compressed assets after build. */
  compress?: boolean;
  /** Compression algorithms when `compress` is enabled. Defaults to `["gzip"]`. */
  compressTypes?: ("brotli" | "gzip")[];
  /** Archive the build output directory into a `.zip` file after build. */
  archiver?: boolean;
  /** Options for the `.zip` archive plugin. */
  archiverPluginOptions?: ArchiverPluginOptions;
  /** Whether Vite is running a production build. */
  isBuild?: boolean;
  /** Current Vite mode (`development` / `production` / custom). */
  mode?: string;
  /** Loaded Vite environment variables. */
  env?: Record<string, string>;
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
  /** Reserved for library-specific extensions. */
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
