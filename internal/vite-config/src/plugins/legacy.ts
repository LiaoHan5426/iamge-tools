import legacy from "@vitejs/plugin-legacy";
import type { Plugin, PluginOption } from "vite-plus";
import type { LegacyPluginOptions } from "../typing.ts";

/** Older browsers load the legacy bundle; runtime fallback covers missing Worker and WASM. */
export const legacyTargets = [
  "ie >= 11",
  "firefox >= 67",
  "chrome >= 64",
  "safari >= 11.1",
  "edge >= 79",
];

const LEGACY_GUARD_RE =
  /import'data:text\/javascript,[^']*';\s*export function __vite_legacy_guard\(\)\{[\s\S]*?\(\)\.next\(\)\};?/;

function stripLegacyGuardPlugin(stripWorkerGuard: boolean, stripGuardChunks: string[]): Plugin {
  const chunkSet = new Set(stripGuardChunks);

  return {
    name: "vite:strip-legacy-guard",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_options, bundle) {
        for (const output of Object.values(bundle)) {
          if (output.type !== "chunk") continue;
          const isWorker = stripWorkerGuard && output.fileName.includes("worker");
          if (!isWorker && !chunkSet.has(output.fileName)) continue;
          output.code = output.code.replace(LEGACY_GUARD_RE, "");
        }
      },
    },
  };
}

export function viteLegacyPlugin(options: LegacyPluginOptions = {}): PluginOption[] {
  const {
    targets = legacyTargets,
    modernPolyfills = true,
    stripWorkerGuard = true,
    stripGuardChunks = [],
  } = options;
  const plugins: PluginOption[] = [
    ...legacy({
      targets,
      modernPolyfills,
    }),
  ];

  if (stripWorkerGuard || stripGuardChunks.length > 0) {
    plugins.push(stripLegacyGuardPlugin(stripWorkerGuard, stripGuardChunks));
  }

  return plugins;
}
