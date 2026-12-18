import { defineConfig } from "vite-plus";
import { fmtConfig } from "@internal/oxfmt-config";
import { lintConfig } from "@internal/oxlint-config";

export default defineConfig({
  fmt: fmtConfig,
  lint: lintConfig,
  staged: {
    "*.{ts,tsx,vue,js,mjs}": "vp check --fix",
  },
  run: {
    cache: {
      scripts: false,
      tasks: true,
    },
  },
});
