import type { UserConfig } from "vite-plus";

export const fmtConfig: NonNullable<UserConfig["fmt"]> = {
  printWidth: 100,
  tabWidth: 2,
  semi: true,
  singleQuote: false,
  quoteProps: "as-needed",
  trailingComma: "all",
  bracketSpacing: true,
  bracketSameLine: false,
  arrowParens: "always",
  endOfLine: "lf",
  insertFinalNewline: true,
  proseWrap: "preserve",
  embeddedLanguageFormatting: "auto",
  htmlWhitespaceSensitivity: "css",
  sortPackageJson: false,
  sortImports: false,
  ignorePatterns: [
    "**/dist/**",
    "**/lib/**",
    "**/coverage/**",
    "**/node_modules/**",
    ".dsh-*/**",
    "歪瓜裂枣/**",
    "测试图片/**",
  ],
  overrides: [
    {
      files: ["*.json", "**/*.json", "*.jsonc", "**/*.jsonc"],
      options: { trailingComma: "none", quoteProps: "preserve", singleQuote: false },
    },
  ],
};
