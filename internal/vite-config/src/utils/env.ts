import { loadEnv } from "vite-plus";

export interface ConvertedViteEnv {
  base: string;
  devHost: string;
  port: number;
  raw: Record<string, string>;
}

const getNonEmptyString = (value: string | undefined, fallback: string) =>
  value?.trim() || fallback;

const getNumber = (value: string | undefined, fallback: number) => Number(value) || fallback;

export function loadAndConvertEnv(mode: string, root = process.cwd()): ConvertedViteEnv {
  const raw = loadEnv(mode, root, "VITE_");
  return {
    base: getNonEmptyString(raw.VITE_BASE, "./"),
    devHost: getNonEmptyString(raw.VITE_DEV_HOST, "127.0.0.1"),
    port: getNumber(raw.VITE_PORT, 5173),
    raw,
  };
}
