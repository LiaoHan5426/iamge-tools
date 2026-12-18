interface BrandVersion {
  brand: string;
  version: string;
}
interface BrowserNavigator {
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

export async function detectBrowserLowMemoryMode(browserNavigator: BrowserNavigator) {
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
      // 部分内嵌 Chromium 禁止高熵 UA 信息，继续使用传统 UA 判断。
    }
  }
  const userAgent = browserNavigator.userAgent || "";
  const explicitly32Bit =
    /(?:WOW64|Win32|i[3-6]86|x86)(?!_64)/i.test(userAgent) &&
    !/(?:Win64|x64|x86_64|amd64)/i.test(userAgent);
  const chromiumVersion = userAgent.match(/(?:Chrome|Chromium)\/(\d+)/i);
  return explicitly32Bit || Boolean(chromiumVersion && Number(chromiumVersion[1]) <= 110);
}
