import { createRequire } from "node:module";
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

/**
 * Downlevel a standalone IIFE/UMD bundle to genuine ES5 for IE11 `<script>` consumers
 * using the `@babel/core` + `@babel/preset-env` + `core-js` shipped with `@vitejs/plugin-legacy`.
 */
export function viteEs5CompatPlugin(targets: string[] = ["ie >= 11"]): Plugin {
  const selfRequire = createRequire(import.meta.url);
  const legacyRequire = createRequire(selfRequire.resolve("@vitejs/plugin-legacy"));
  const babel = legacyRequire("@babel/core") as {
    transformAsync(
      code: string,
      options: Record<string, unknown>,
    ): Promise<{ code?: string | null } | null>;
  };
  const presetEnv = legacyRequire.resolve("@babel/preset-env");
  const ie11PolyfillModules = [
    "core-js/modules/es.promise.js",
    "core-js/modules/es.object.assign.js",
    "core-js/modules/es.array.from.js",
    "core-js/modules/es.array.includes.js",
    "core-js/modules/es.number.is-finite.js",
    "core-js/modules/es.typed-array.fill.js",
    "core-js/modules/es.symbol.js",
    "core-js/modules/es.symbol.iterator.js",
    "core-js/modules/es.array.iterator.js",
  ].map((id) => legacyRequire.resolve(id).replaceAll("\\", "/"));

  const polyfillVirtualId = "\0vite-es5-ie11-polyfills";

  return {
    name: "vite:es5-compat-transpile",
    apply: "build",
    enforce: "post",
    resolveId(source) {
      if (source === "virtual:ie11-polyfills") return polyfillVirtualId;
      return null;
    },
    load(id) {
      if (id === polyfillVirtualId) {
        return ie11PolyfillModules.map((mod) => `import ${JSON.stringify(mod)};`).join("\n");
      }
      return null;
    },
    async renderChunk(code, chunk) {
      if (!chunk.fileName.endsWith(".js")) return null;
      const result = await babel.transformAsync(code, {
        babelrc: false,
        configFile: false,
        compact: false,
        sourceType: "script",
        presets: [
          [
            presetEnv,
            {
              targets,
              modules: false,
              bugfixes: true,
              loose: true,
            },
          ],
        ],
      });
      return result?.code ? { code: result.code, map: null } : null;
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
