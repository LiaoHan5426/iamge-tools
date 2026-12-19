import type { BrowserCapability } from "./types.js";

const SIMD_PROBE = new Uint8Array([
  0, 97, 115, 109, 1, 0, 0, 0, 1, 4, 1, 96, 0, 0, 3, 2, 1, 0, 10, 9, 1, 7, 0, 65, 0, 253, 15, 26,
  11,
]);

export interface CapabilityScope {
  Worker?: unknown;
  WebAssembly?: { validate?: (bytes: Uint8Array<ArrayBuffer>) => boolean };
  createImageBitmap?: unknown;
  OffscreenCanvas?: unknown;
  Blob?: unknown;
  FileReader?: unknown;
  Promise?: unknown;
  Uint8Array?: unknown;
  URL?: { createObjectURL?: unknown };
  webkitURL?: { createObjectURL?: unknown };
  navigator?: { gpu?: unknown };
}

function hasPrototypeMethod(ctor: unknown, method: string): boolean {
  if (typeof ctor !== "function") return false;
  const proto = (ctor as { prototype?: Record<string, unknown> }).prototype;
  return Boolean(proto && typeof proto[method] === "function");
}

export function getWorkerCapability(scope: CapabilityScope = globalThis): BrowserCapability {
  const missing: string[] = [];
  let simdSupported = false;
  if (typeof scope.Worker !== "function") missing.push("Worker");
  if (scope.WebAssembly && typeof scope.WebAssembly.validate === "function") {
    try {
      simdSupported = scope.WebAssembly.validate(SIMD_PROBE);
    } catch {
      simdSupported = false;
    }
  }
  if (typeof scope.createImageBitmap !== "function") missing.push("createImageBitmap");
  if (!hasPrototypeMethod(scope.OffscreenCanvas, "convertToBlob")) {
    missing.push("OffscreenCanvas");
  }
  if (!hasPrototypeMethod(scope.Blob, "arrayBuffer") && typeof scope.FileReader !== "function") {
    missing.push("Blob.arrayBuffer / FileReader");
  }
  const webgpuSupported = Boolean(scope.navigator && scope.navigator.gpu);
  return {
    supported: missing.length === 0,
    simdSupported,
    webgpuSupported,
    reason: missing.length ? `浏览器缺少 ${missing.join("、")}` : "",
  };
}

export function getCompatCapability(scope: CapabilityScope = globalThis): BrowserCapability {
  let hasCanvas2d = false;
  if (typeof document !== "undefined") {
    const canvas = document.createElement("canvas");
    hasCanvas2d = Boolean(
      canvas && typeof canvas.getContext === "function" && canvas.getContext("2d"),
    );
  }
  const urlApi = scope.URL || scope.webkitURL;
  const supported = Boolean(
    scope.Promise &&
    scope.Uint8Array &&
    scope.Blob &&
    hasCanvas2d &&
    (scope.FileReader || (urlApi && typeof urlApi.createObjectURL === "function")),
  );
  return {
    supported,
    simdSupported: false,
    mode: "compatibility",
    reason: supported ? "" : "浏览器缺少 Canvas 2D、Promise 或图片读取能力",
  };
}

export function getBrowserCapability(scope: CapabilityScope = globalThis): BrowserCapability {
  const native = getWorkerCapability(scope);
  const compat = getCompatCapability(scope);
  return {
    supported: native.supported || compat.supported,
    reason: native.supported || compat.supported ? "" : native.reason || compat.reason,
    workerSupported: native.supported,
    workerReason: native.reason,
    simdSupported: native.simdSupported,
    webgpuSupported: native.webgpuSupported,
    compatibilitySupported: compat.supported,
  };
}

interface BrandVersion {
  brand: string;
  version: string;
}

export interface BrowserNavigatorLike {
  userAgent?: string;
  userAgentData?: {
    brands?: BrandVersion[];
    getHighEntropyValues?: (keys: string[]) => Promise<{
      wow64?: boolean;
      bitness?: string;
      fullVersionList?: BrandVersion[];
    }>;
  };
}

export async function detectBrowserLowMemoryMode(
  browserNavigator: BrowserNavigatorLike,
): Promise<boolean> {
  const userAgentData = browserNavigator.userAgentData;
  if (userAgentData && typeof userAgentData.getHighEntropyValues === "function") {
    try {
      const values = await userAgentData.getHighEntropyValues([
        "architecture",
        "bitness",
        "wow64",
        "fullVersionList",
      ]);
      if (values.wow64 || values.bitness === "32") return true;
      const versions = values.fullVersionList || userAgentData.brands || [];
      const chromium = versions.find((item) =>
        /Chromium|Chrome|Microsoft Edge/i.test(item.brand || ""),
      );
      if (chromium && Number.parseInt(chromium.version, 10) <= 110) return true;
    } catch {
      // Fallback to classic UA check when high-entropy UA hints are blocked.
    }
  }
  const userAgent = browserNavigator.userAgent || "";
  const explicitly32Bit =
    /(?:WOW64|Win32|i[3-6]86|x86)(?!_64)/i.test(userAgent) &&
    !/(?:Win64|x64|x86_64|amd64)/i.test(userAgent);
  const chromiumVersion = userAgent.match(/(?:Chrome|Chromium)\/(\d+)/i);
  return explicitly32Bit || Boolean(chromiumVersion && Number(chromiumVersion[1]) <= 110);
}
