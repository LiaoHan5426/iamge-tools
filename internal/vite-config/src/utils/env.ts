import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { loadEnv } from "vite-plus";

export interface PackageJsonMeta {
  name?: string;
  version?: string;
  description?: string;
  license?: string;
  homepage?: string;
  author?: string | { name?: string; email?: string; url?: string };
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  peerDependencies?: Record<string, string>;
}

export async function readPackageJson(root = process.cwd()): Promise<PackageJsonMeta> {
  const raw = await readFile(join(root, "package.json"), "utf8");
  return JSON.parse(raw) as PackageJsonMeta;
}

export interface ConvertedViteEnv {
  archiver: boolean;
  base: string;
  compress: boolean;
  compressTypes: ("brotli" | "gzip")[];
  devHost: string;
  port: number;
  raw: Record<string, string>;
}

const getBoolean = (value: string | undefined) => value === "true";

const getNonEmptyString = (value: string | undefined, fallback: string) =>
  value?.trim() || fallback;

const getNumber = (value: string | undefined, fallback: number) => Number(value) || fallback;

export function loadAndConvertEnv(mode: string, root = process.cwd()): ConvertedViteEnv {
  const raw = loadEnv(mode, root, "VITE_");
  const compressTypes = (raw.VITE_COMPRESS ?? "")
    .split(",")
    .map((item) => item.trim())
    .filter((item): item is "brotli" | "gzip" => item === "brotli" || item === "gzip");

  return {
    archiver: getBoolean(raw.VITE_ARCHIVER),
    base: getNonEmptyString(raw.VITE_BASE, "./"),
    compress: compressTypes.length > 0,
    compressTypes: compressTypes.length > 0 ? compressTypes : ["gzip"],
    devHost: getNonEmptyString(raw.VITE_DEV_HOST, "127.0.0.1"),
    port: getNumber(raw.VITE_PORT, 5173),
    raw,
  };
}
