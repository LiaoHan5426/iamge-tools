import type { PluginOption } from "vite-plus";

/**
 * Stub Node built-in modules imported behind runtime environment guards in browser/worker bundles.
 */
export function viteEmptyBuiltinsPlugin(modules: string[]): PluginOption {
  const targetSet = new Set(modules);
  const virtualId = "\0vite-empty-builtin";

  return {
    name: "vite:empty-builtins",
    resolveId(source) {
      const normalized = source.startsWith("node:") ? source.slice(5) : source;
      if (targetSet.has(source) || targetSet.has(normalized)) {
        return virtualId;
      }
      return null;
    },
    load(id) {
      if (id === virtualId) {
        return "export default {};";
      }
      return null;
    },
  };
}
