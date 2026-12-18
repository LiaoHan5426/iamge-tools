import { describe, expect, it } from "vite-plus/test";
import { largestInnerRectangle } from "../packages/image-correction/src/imageCorrectionCrop.js";
import { detectBrowserLowMemoryMode } from "../packages/image-correction/src/imageCorrectionEnvironment.js";
import { configureOrtWasmPaths } from "../packages/image-correction/src/imageCorrectionOrtAssets.js";
import {
  initializeOpenCvModule,
  type OpenCvModule,
} from "../packages/image-correction/src/imageCorrectionRuntime.js";
import {
  aggregateOrientation,
  selectSkewResult,
  shouldCorrectSkew,
  weightedMedian,
} from "../packages/image-correction/src/imageCorrectionMath.js";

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

  it("四分之一圈交换宽高，斜向裁剪左右对称", () => {
    expect(largestInnerRectangle(800, 600, -90)).toEqual({ width: 600, height: 800 });
    expect(largestInnerRectangle(800, 600, 180)).toEqual({ width: 800, height: 600 });
    expect(largestInnerRectangle(800, 600, 45)).toEqual({ width: 420, height: 420 });
    expect(largestInnerRectangle(800, 600, -5)).toEqual(largestInnerRectangle(800, 600, 5));
  });
});

describe("运行资源", () => {
  it.each(["", "index.js", "imageCorrection.worker.js?v=1"])(
    "从子路径入口 %s 定位 WASM",
    (entry) => {
      const runtime = { env: { wasm: {} } };
      const base = "https://example.org/app/static/imageCorrection/";
      configureOrtWasmPaths(runtime, base + entry);
      expect(runtime.env.wasm).toEqual({
        numThreads: 1,
        proxy: false,
        wasmPaths: {
          mjs: base + "wasm/ort-wasm-simd-threaded.js",
          wasm: base + "wasm/ort-wasm-simd-threaded.wasm",
        },
      });
    },
  );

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
