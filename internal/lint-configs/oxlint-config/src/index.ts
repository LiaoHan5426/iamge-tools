import { fileURLToPath } from "node:url";
import type { UserConfig } from "vite-plus";

const INTERNAL_PACKAGE_GROUPS = [
  {
    group: ["@internal/vite-config", "@internal/vite-config/*"],
    message: "@internal/vite-config 属于 internal 构建包，仅允许在 vite.config.ts 中引入。",
  },
  {
    group: ["@internal/oxfmt-config", "@internal/oxlint-config"],
    message: "internal/lint-configs 仅允许在仓库工程配置中引入。",
  },
];

export const lintConfig: NonNullable<UserConfig["lint"]> = {
  plugins: ["eslint", "typescript", "unicorn", "import", "vue", "node", "vitest", "oxc"],
  jsPlugins: [
    { name: "vite-plus", specifier: "vite-plus/oxlint-plugin" },
    {
      name: "import-x-js",
      specifier: fileURLToPath(import.meta.resolve("eslint-plugin-import-x")),
    },
  ],
  categories: { correctness: "error", suspicious: "warn" },
  env: { browser: true, es2024: true, node: true },
  globals: { document: "readonly", navigator: "readonly", window: "readonly" },
  ignorePatterns: [
    "**/dist/**",
    "**/lib/**",
    "**/coverage/**",
    "**/node_modules/**",
    ".dsh-*/**",
    "歪瓜裂枣/**",
    "测试图片/**",
    "**/*.md",
    "**/*.svg",
    "**/*.py",
  ],
  rules: {
    "vite-plus/prefer-vite-plus-imports": "error",
    "import-x-js/no-relative-packages": "error",
    "import/no-cycle": "error",
    "import/no-self-import": "error",
    "import/no-absolute-path": "error",
    "no-restricted-imports": [
      "error",
      {
        patterns: INTERNAL_PACKAGE_GROUPS,
      },
    ],
    "accessor-pairs": ["error", { enforceForClassMembers: true, setWithoutGet: true }],
    "array-callback-return": "error",
    "block-scoped-var": "error",
    "default-case-last": "error",
    eqeqeq: ["error", "always"],
    "no-alert": "error",
    "no-array-constructor": "error",
    "no-case-declarations": "error",
    "no-console": ["error", { allow: ["warn", "error"] }],
    "no-empty": ["error", { allowEmptyCatch: true }],
    "import/no-unassigned-import": "off",
  },
  overrides: [
    {
      files: ["vite.config.ts", "**/vite.config.ts", "internal/**"],
      rules: {
        "no-restricted-imports": "off",
      },
    },
    {
      // DedicatedWorkerGlobalScope.postMessage(message, transfer) does not accept targetOrigin.
      files: ["**/*.worker.ts"],
      rules: {
        "unicorn/require-post-message-target-origin": "off",
        "unicorn/prefer-add-event-listener": "off",
      },
    },
    {
      // 保留迁移前的 v11 核心几何算法实现，避免改动大量 var 作用域引入数值回归
      files: ["packages/image-correction/src/imageCorrectionV11Core.ts"],
      rules: {
        "eslint/block-scoped-var": "off",
        "eslint/no-shadow": "off",
        "unicorn/consistent-function-scoping": "off",
        "unicorn/no-array-sort": "off",
      },
    },
  ],
};
