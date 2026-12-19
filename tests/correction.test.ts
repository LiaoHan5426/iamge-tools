import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { applyCleanToSurface } from "../packages/image-tools/src/clean/index.js";
import {
  detectBrowserLowMemoryMode,
  getWorkerCapability,
} from "../packages/image-tools/src/core/capability.js";
import {
  initializeOpenCvModule,
  type OpenCvModule,
} from "../packages/image-tools/src/core/opencv.js";
import { configureOrtWasmPaths } from "../packages/image-tools/src/core/ort.js";
import type { CanvasSurface } from "../packages/image-tools/src/core/types.js";
import {
  aggregateOrientation,
  isValidQuad,
  largestInnerRectangle,
  projectiveMatrix,
  selectSkewResult,
  shouldCorrectSkew,
  weightedMedian,
} from "../packages/image-tools/src/correction/geometry/math.js";
import { DEFAULT_SEGMENTATION_MODEL } from "../packages/image-tools/src/correction/geometry/segment-onnx.js";
import { applyEnhanceToSurface } from "../packages/image-tools/src/enhance/index.js";

function createMockSurface(
  width: number,
  height: number,
  fill: (x: number, y: number) => [number, number, number],
) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const [r, g, b] = fill(x, y);
      const i = (y * width + x) * 4;
      data[i] = r;
      data[i + 1] = g;
      data[i + 2] = b;
      data[i + 3] = 255;
    }
  }
  const imageData = { width, height, data } as ImageData;
  const ctx = {
    getImageData: () => imageData,
    putImageData: (next: ImageData) => {
      data.set(next.data);
    },
    drawImage: () => {},
  };
  const surface = {
    width,
    height,
    getContext: () => ctx,
  } as unknown as CanvasSurface;
  return { surface, data };
}

describe("几何与方向识别", () => {
  it("按线段长度加权，忽略少量短线的离群角度", () => {
    expect(weightedMedian([2, 15, -16], [100, 3, 4])).toBe(2);
    expect(selectSkewResult([]).reasonCode).toBe("NO_LINES");
  });

  it.each([
    [0.29, false],
    [0.3, true],
    [-10, true],
  ] as const)("小角度阈值 %s", (residual, expected) => {
    const lines = Array.from({ length: 8 }, () => ({ residual, length: 20, accepted: true }));
    expect(shouldCorrectSkew(selectSkewResult(lines))).toBe(expected);
  });

  it("大角度候选需要二次确认", () => {
    const result = selectSkewResult(
      Array.from({ length: 30 }, () => ({ residual: -18, length: 100 })),
    );
    expect(result.reasonCode).toBe("LARGE_ANGLE_CANDIDATE");
    expect(shouldCorrectSkew(result)).toBe(false);
    expect(shouldCorrectSkew(result, true)).toBe(true);
  });

  it("合并旋转视图时对齐概率和模型原始分数", () => {
    const result = aggregateOrientation([
      [0, 1, 0, 0],
      [0, 0, 1000, 0],
      [0, 0, 0, 1],
      [1, 0, 0, 0],
    ]);
    expect(result).toMatchObject({ orientation: 90, consistency: 1, confidence: 1 });
  });

  it("校验凸四边形与透视映射矩阵", () => {
    const rect: [number, number][] = [
      [0, 0],
      [100, 0],
      [100, 80],
      [0, 80],
    ];
    expect(isValidQuad(rect)).toBe(true);
    expect(
      isValidQuad([
        [0, 0],
        [100, 80],
        [100, 0],
        [0, 80],
      ]),
    ).toBe(false);
    const m = projectiveMatrix(rect);
    expect(m[0]).toBeCloseTo(100);
    expect(m[4]).toBeCloseTo(80);
  });

  it("四分之一圈交换宽高，斜向裁剪左右对称", () => {
    expect(largestInnerRectangle(800, 600, -90)).toEqual({ width: 600, height: 800 });
    expect(largestInnerRectangle(800, 600, 180)).toEqual({ width: 800, height: 600 });
    expect(largestInnerRectangle(800, 600, 45)).toEqual({ width: 420, height: 420 });
    expect(largestInnerRectangle(800, 600, -5)).toEqual(largestInnerRectangle(800, 600, 5));
  });
});

describe("清晰度增强与污渍清理（纯 TS 兼容路径）", () => {
  it("清晰度增强拉大边缘对比度而不破坏平坦背景", () => {
    const { surface, data } = createMockSurface(32, 32, (x) =>
      x < 16 ? [80, 80, 80] : [200, 200, 200],
    );
    const leftEdgeBefore = data[(16 * 32 + 15) * 4];
    const rightEdgeBefore = data[(16 * 32 + 16) * 4];
    const out = applyEnhanceToSurface(surface, {
      sharpen: 1.0,
      radius: 1,
      threshold: 2,
      contrast: 0.4,
    });
    expect(out.sharpenApplied).toBe(true);
    expect(out.contrastApplied).toBe(true);
    const leftEdgeAfter = data[(16 * 32 + 15) * 4];
    const rightEdgeAfter = data[(16 * 32 + 16) * 4];
    expect(rightEdgeAfter - leftEdgeAfter).toBeGreaterThan(rightEdgeBefore - leftEdgeBefore);
  });

  it("污渍清理去除孤立黑点并保留红色印章像素", () => {
    const { surface, data } = createMockSurface(48, 48, (x, y) => {
      // Isolated 3x3 dark dust speck at (12, 12)
      if (x >= 11 && x <= 13 && y >= 11 && y <= 13) return [40, 40, 40];
      // Red stamp mark at (34, 34)
      if (x >= 33 && x <= 35 && y >= 33 && y <= 35) return [210, 45, 45];
      return [240, 240, 240];
    });
    const out = applyCleanToSurface(surface, {
      normalizeBackground: false,
      removeStains: true,
      stainSensitivity: 0.7,
      maxStainSize: 12,
      denoise: 0,
    });
    expect(out.stainsCleaned).toBeGreaterThanOrEqual(1);
    // Dust pixel at (12, 12) should be restored close to paper brightness
    expect(data[(12 * 48 + 12) * 4]).toBeGreaterThan(200);
    // Red stamp pixel at (34, 34) must remain red
    const redIdx = (34 * 48 + 34) * 4;
    expect(data[redIdx] - data[redIdx + 1]).toBeGreaterThan(100);
  });
});

describe("运行资源与能力探测", () => {
  it.each(["", "index.js", "standard.worker.js?v=1"])("从子路径入口 %s 定位 WASM", (entry) => {
    const runtime = { env: { wasm: {} } };
    const base = "https://example.org/app/static/imageTools/";
    configureOrtWasmPaths(runtime, base + entry);
    expect(runtime.env.wasm).toEqual({
      numThreads: 1,
      proxy: false,
      wasmPaths: {
        mjs: `${base}wasm/ort-wasm-simd-threaded.js`,
        wasm: `${base}wasm/ort-wasm-simd-threaded.wasm`,
      },
    });
  });

  it("在缺少 Worker/OffscreenCanvas 时准确报告缺失能力", () => {
    const cap = getWorkerCapability({});
    expect(cap.supported).toBe(false);
    expect(cap.simdSupported).toBe(false);
    expect(cap.reason).toContain("Worker");
  });

  it("OpenCV 已初始化时跳过会返回自身的 then", async () => {
    const runtime = {
      Mat: class {},
      // oxlint-disable-next-line unicorn/no-thenable -- 模拟 OpenCV 的真实接口
      then() {
        throw new Error("unexpected then");
      },
    };
    const initialized = await initializeOpenCvModule(runtime);
    expect(initialized).toBe(runtime);
    expect(runtime.then).toBeUndefined();
  });

  it("OpenCV 为 Promise 时等待就绪并透传初始化错误", async () => {
    const runtime: OpenCvModule = {
      Mat: Object,
      // oxlint-disable-next-line unicorn/no-thenable -- 模拟 Emscripten 模块返回自身 then
      then(cb) {
        cb(runtime);
      },
    };
    const pending: OpenCvModule = {
      // oxlint-disable-next-line unicorn/no-thenable -- 模拟异步就绪的 OpenCV thenable
      then(onFulfilled) {
        queueMicrotask(() => onFulfilled(runtime));
      },
    };
    const initialized = await initializeOpenCvModule(pending);
    expect(initialized).toBe(runtime);
    expect(runtime.then).toBeUndefined();

    await expect(initializeOpenCvModule(Promise.reject(new Error("wasm oom")))).rejects.toThrow(
      "wasm oom",
    );
  });

  it("OpenCV 为工厂函数时调用并完成初始化", async () => {
    const runtime = { Mat: class {} };
    const initialized = await initializeOpenCvModule(() => Promise.resolve(runtime));
    expect(initialized).toBe(runtime);
  });
});

describe("低内存环境", () => {
  it("高熵信息区分 32 位进程和 64 位平台", async () => {
    expect(
      await detectBrowserLowMemoryMode({
        userAgentData: { getHighEntropyValues: async () => ({ wow64: true }) },
      }),
    ).toBe(true);
  });

  it.each([
    ["Chrome/110.0", true],
    ["Win32", true],
    ["x86_64 Chrome/111.0", false],
  ] as const)("无法读取高熵信息时使用 %s", async (userAgent, expected) => {
    expect(
      await detectBrowserLowMemoryMode({
        userAgent,
        userAgentData: {
          getHighEntropyValues: async () => {
            throw new Error("denied");
          },
        },
      }),
    ).toBe(expected);
  });
});

describe("文档分割 ONNX 资产", () => {
  it("内置 DocAligner LCNet100 权重文件存在且 SHA-256 校验通过", () => {
    expect(DEFAULT_SEGMENTATION_MODEL).toBe("models/docaligner-lcnet100.onnx");
    const filePath = resolve("packages/image-tools/assets", DEFAULT_SEGMENTATION_MODEL);
    const bytes = readFileSync(filePath);
    expect(bytes.byteLength).toBe(4767987);
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    expect(sha256).toBe("f4117b786e3a18470f3865c93f3c2bd69d9b998edd60f385574a5c665e79594e");
  });
});
