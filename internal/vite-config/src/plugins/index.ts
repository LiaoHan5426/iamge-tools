import viteVue from "@vitejs/plugin-vue";
import type { PluginOption } from "vite-plus";
import type {
  ApplicationPluginOptions,
  CommonPluginOptions,
  ConditionPlugin,
  LibraryPluginOptions,
} from "../typing.ts";
import { viteCopyAssetsPlugin } from "./copy-assets.ts";
import { viteEmptyBuiltinsPlugin } from "./empty-builtins.ts";
import { legacyTargets, viteEs5CompatPlugin, viteLegacyPlugin } from "./legacy.ts";
import { vitePrintPlugin } from "./print.ts";
import { viteVerifyAssetsPlugin } from "./verify-assets.ts";

export async function loadConditionPlugins(
  conditionPlugins: ConditionPlugin[],
): Promise<PluginOption[]> {
  const plugins: PluginOption[] = [];
  for (const conditionPlugin of conditionPlugins) {
    if (conditionPlugin.condition) {
      const resolved = await conditionPlugin.plugins();
      plugins.push(...resolved);
    }
  }
  return plugins.flat();
}

export function loadCommonPlugins(options: CommonPluginOptions): ConditionPlugin[] {
  const { copyAssets, emptyBuiltins, isBuild, legacy = true, verifyAssets } = options;

  return [
    {
      condition: Boolean(legacy),
      plugins: () => viteLegacyPlugin(typeof legacy === "object" ? legacy : {}),
    },
    {
      condition: Boolean(emptyBuiltins?.length),
      plugins: () => [viteEmptyBuiltinsPlugin(emptyBuiltins ?? [])],
    },
    {
      condition: Boolean(isBuild && copyAssets?.length),
      plugins: () => [viteCopyAssetsPlugin(copyAssets ?? [])],
    },
    {
      condition: Boolean(isBuild && verifyAssets?.length),
      plugins: () => [viteVerifyAssetsPlugin(verifyAssets ?? [])],
    },
  ];
}

export async function loadApplicationPlugins(
  options: ApplicationPluginOptions,
): Promise<PluginOption[]> {
  const { isBuild, print = !isBuild, printInfoMap, vue = true, ...commonOptions } = options;

  const commonPlugins = loadCommonPlugins({
    ...commonOptions,
    isBuild,
  });

  return loadConditionPlugins([
    {
      condition: vue,
      plugins: () => [viteVue()],
    },
    ...commonPlugins,
    {
      condition: Boolean(!isBuild && print && printInfoMap),
      plugins: () => [vitePrintPlugin({ infoMap: printInfoMap })],
    },
  ]);
}

export async function loadLibraryPlugins(options: LibraryPluginOptions): Promise<PluginOption[]> {
  const commonPlugins = loadCommonPlugins(options);
  return loadConditionPlugins(commonPlugins);
}

export {
  legacyTargets,
  viteCopyAssetsPlugin,
  viteEmptyBuiltinsPlugin,
  viteEs5CompatPlugin,
  viteLegacyPlugin,
  vitePrintPlugin,
  viteVerifyAssetsPlugin,
};
