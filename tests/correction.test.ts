import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  applyCleanToSurface,
  CLEAN_DEFAULTS,
  estimateCleanParams,
  resolveCleanParams,
} from "../packages/image-tools/src/clean/index.js";
import {
  detectBrowserLowMemoryMode,
  getWorkerCapability,
} from "../packages/image-tools/src/core/capability.js";
import {
  initializeOpenCvModule,
  type OpenCvModule,
} from "../packages/image-tools/src/core/opencv.js";
import {
  measureDocumentPixels,
  type DocumentImageStats,
} from "../packages/image-tools/src/core/image-stats.js";
import { configureOrtWasmPaths } from "../packages/image-tools/src/core/ort.js";
import type { CanvasSurface } from "../packages/image-tools/src/core/types.js";
import {
  createDiagnosticReporter,
  summarizeScan,
} from "../packages/image-tools/src/correction/diagnostics.js";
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
import {
  predictTextTiles,
  resolveDirection,
} from "../packages/image-tools/src/correction/orientation/refine.js";
import type {
  CorrectionDiagnosticEvent,
  DocumentScanDiagnostic,
  OrientationPrediction,
} from "../packages/image-tools/src/correction/types.js";
import {
  applyEnhanceToSurface,
  ENHANCE_DEFAULTS,
  estimateEnhanceParams,
  resolveEnhanceParams,
} from "../packages/image-tools/src/enhance/index.js";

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

function vote(orientation: number, confidence = 0.92): OrientationPrediction {
  return { orientation, confidence, margin: confidence - 0.05, consistency: 1 };
}

describe("文字切块方向投票", () => {
  const PAGE_W = 400;
  const PAGE_H = 600;
  const page = { width: PAGE_W, height: PAGE_H } as unknown as ImageBitmap;
  const tileDraws: number[][] = [];

  /** Text rows at the top, a dense red stamp in the middle, blank paper below. */
  function stubPageCanvas() {
    const data = new Uint8ClampedArray(PAGE_W * PAGE_H * 4);
    for (let y = 0; y < PAGE_H; y += 1) {
      for (let x = 0; x < PAGE_W; x += 1) {
        const i = (y * PAGE_W + x) * 4;
        const text = y >= 20 && y < 200 && y % 6 === 0;
        const stamp = y >= 250 && y < 450 && x >= 100 && x < 300 && y % 4 === 0;
        const [r, g, b] = text ? [20, 20, 20] : stamp ? [220, 40, 40] : [240, 240, 240];
        data.set([r, g, b, 255], i);
      }
    }
    vi.stubGlobal(
      "OffscreenCanvas",
      class {
        constructor(
          public width: number,
          public height: number,
        ) {}
        getContext() {
          return {
            drawImage: (...args: number[]) => {
              if (args.length === 9) tileDraws.push(args.slice(1, 5));
            },
            getImageData: () => ({ width: PAGE_W, height: PAGE_H, data }),
          };
        }
      },
    );
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    tileDraws.length = 0;
  });

  it("切块落在文字区域，避开红色印章和空白纸面", async () => {
    stubPageCanvas();
    const result = await predictTextTiles(page, async () => vote(0));
    expect(result).toMatchObject({ orientation: 0, local: true, tiles: 3 });
    expect(tileDraws).toHaveLength(3);
    for (const [, y, side] of tileDraws) {
      expect(side).toBe(160);
      expect(y + side / 2).toBeLessThan(250);
    }
  });

  it("任一切块明确反对时放弃投票", async () => {
    stubPageCanvas();
    let call = 0;
    const result = await predictTextTiles(page, async () => vote(call++ === 1 ? 180 : 0));
    expect(result).toBeNull();
  });

  it("整页未饱和时由切块纠正误判的倒置，饱和时不再追加推理", async () => {
    stubPageCanvas();
    const upsideDown = vote(180, 0.67);
    const corrected = await resolveDirection(page, async () => vote(0), upsideDown);
    expect(corrected).toMatchObject({ orientation: 0, local: true });

    const predict = vi.fn<() => Promise<OrientationPrediction>>(async () => vote(0));
    const saturated = vote(90, 0.92);
    expect(await resolveDirection(page, predict, saturated)).toBe(saturated);
    expect(predict).not.toHaveBeenCalled();
  });

  it("切块不可用时保留已接受的整页结果", async () => {
    const base = vote(90, 0.7);
    expect(await resolveDirection(page, async () => vote(0), base)).toBe(base);
  });

  it("复核决策和每个切块的投票通过诊断回调上报", async () => {
    stubPageCanvas();
    const report = vi.fn<(stage: string, details?: unknown) => void>();
    await resolveDirection(page, async () => vote(0), vote(180, 0.67), report);
    expect(report).toHaveBeenCalledOnce();
    const [stage, details] = report.mock.calls[0];
    expect(stage).toBe("方向复核");
    expect(details).toMatchObject({
      decision: "文字切块投票",
      base: { orientation: 180 },
      result: { orientation: 0, tiles: 3 },
    });
    expect((details as { votes: unknown[] }).votes).toHaveLength(3);
  });
});

describe("诊断参数", () => {
  const scan = {
    w: 100,
    h: 80,
    lines: [],
    counts: "3/2/1（连续 1/1）",
    families: "—/—",
    ranked: [
      { name: "保留原图 / 仅阅读方向", p: [] },
      { name: "亮区轮廓", p: [], score: 0.01234, edge: 0.8 },
      { name: "内部纸边组合", p: [], rejected: "拉伸或白边过大" },
    ],
    best: { name: "亮区轮廓", p: [] },
    ms: 12,
    reason: "纸边成立",
  } satisfies DocumentScanDiagnostic;

  it("未开启或显式关闭时不创建上报器", () => {
    expect(createDiagnosticReporter(undefined)).toBeNull();
    expect(createDiagnosticReporter(false)).toBeNull();
  });

  it("true 输出到 console.debug，默认级别为 basic", () => {
    const debug = vi.spyOn(console, "debug").mockImplementation(() => undefined);
    const reporter = createDiagnosticReporter(true);
    expect(reporter?.level).toBe("basic");
    reporter?.source("client")("路由选择", { selected: "standard" });
    expect(debug).toHaveBeenCalledOnce();
    expect(String(debug.mock.calls[0][0])).toContain("client · 路由选择");
    debug.mockRestore();
  });

  it("函数与对象形式把事件交给回调，并标注来源与耗时", () => {
    const onEvent = vi.fn<(event: CorrectionDiagnosticEvent) => void>();
    createDiagnosticReporter(onEvent)?.source("standard")("纠偏决策", { deskewApplied: true });
    expect(onEvent.mock.calls[0][0]).toMatchObject({
      source: "standard",
      stage: "纠偏决策",
      details: { deskewApplied: true },
    });
    expect(onEvent.mock.calls[0][0].elapsedMs).toBeGreaterThanOrEqual(0);

    const verbose = createDiagnosticReporter({ level: "verbose", onEvent });
    expect(verbose?.level).toBe("verbose");
    expect(verbose?.sink("low-memory").verbose).toBe(true);
  });

  it("snapshots 控制步骤快照尺寸，只有带快照的事件才附加 snapshot", () => {
    const onEvent = vi.fn<(event: CorrectionDiagnosticEvent) => void>();
    expect(createDiagnosticReporter(onEvent)?.snapshotSize).toBe(0);
    expect(createDiagnosticReporter({ onEvent, snapshots: true })?.snapshotSize).toBe(480);
    expect(createDiagnosticReporter({ onEvent, snapshots: 10 })?.snapshotSize).toBe(64);
    const reporter = createDiagnosticReporter({ onEvent, snapshots: 5000 });
    expect(reporter?.sink("standard").snapshotSize).toBe(2048);

    const snapshot = { width: 2, height: 1, data: new Uint8ClampedArray(8) } as ImageData;
    const report = reporter!.source("standard");
    report("旋转", { angle: 90 }, snapshot);
    report("纠偏决策", {});
    expect(onEvent.mock.calls[0][0].snapshot).toBe(snapshot);
    expect(onEvent.mock.calls[1][0]).not.toHaveProperty("snapshot");
  });

  it("回调抛错不影响处理流程", () => {
    const reporter = createDiagnosticReporter(() => {
      throw new Error("handler failed");
    });
    expect(() => reporter?.source("compatibility")("自动裁剪")).not.toThrow();
  });

  it("basic 只汇总扫描结论，verbose 附带逐个候选", () => {
    const basic = summarizeScan(scan, false);
    expect(basic).toMatchObject({ best: "亮区轮廓", candidates: 3, rejected: 1, ms: 12 });
    expect(basic).not.toHaveProperty("ranked");

    const verbose = summarizeScan(scan, true) as { ranked: { score?: number }[] };
    expect(verbose.ranked).toHaveLength(3);
    expect(verbose.ranked[1]).toMatchObject({ name: "亮区轮廓", score: 0.012, edge: 0.8 });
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

interface PageSpec {
  stroke?: number;
  shadow?: number;
  noise?: number;
  specks?: boolean;
  blur?: number;
}

function boxBlur(data: Uint8ClampedArray, width: number, height: number, radius: number) {
  const src = new Uint8ClampedArray(data);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      let sum = 0;
      let count = 0;
      for (let dy = -radius; dy <= radius; dy += 1) {
        for (let dx = -radius; dx <= radius; dx += 1) {
          const yy = Math.min(height - 1, Math.max(0, y + dy));
          const xx = Math.min(width - 1, Math.max(0, x + dx));
          sum += src[(yy * width + xx) * 4];
          count += 1;
        }
      }
      const i = (y * width + x) * 4;
      data[i] = sum / count;
      data[i + 1] = data[i];
      data[i + 2] = data[i];
    }
  }
}

/** 600×400 page: text lines of vertical strokes, optional lighting gradient, grain, dust and blur. */
function syntheticPage({
  stroke = 3,
  shadow = 0,
  noise = 0,
  specks = false,
  blur = 0,
}: PageSpec = {}) {
  const width = 600;
  const height = 400;
  const data = new Uint8ClampedArray(width * height * 4);
  let seed = 12345;
  const random = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const paper = 245 - (shadow * x) / width;
      const inText = x >= 60 && x < 540 && y >= 60 && y < 340;
      const lineY = (y - 60) % 40;
      const isInk = inText && lineY < 20 && (x - 60) % (stroke * 3) < stroke;
      const isSpeck = specks && inText && (lineY === 29 || lineY === 30) && x % 15 < 2;
      const grain = noise ? (random() + random() + random() - 1.5) * 2 * noise : 0;
      const v = (isInk || isSpeck ? 40 : paper) + grain;
      const i = (y * width + x) * 4;
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = v;
      data[i + 3] = 255;
    }
  }
  if (blur) boxBlur(data, width, height, blur);
  return measureDocumentPixels(data, width, height);
}

describe("清理与增强自动参数", () => {
  it("测量笔画宽度、对比度和底色", () => {
    const thin = syntheticPage({ stroke: 3 });
    const thick = syntheticPage({ stroke: 6 });
    expect(thin.strokeWidth).toBe(3);
    expect(thick.strokeWidth).toBe(6);
    expect(thin.paperLevel).toBe(245);
    expect(thin.contrast).toBeGreaterThan(190);
    expect(thin.unevenness).toBeLessThan(3);
    expect(thin.noise).toBeLessThan(0.5);
    expect(thin.sharpness).toBeGreaterThan(0.9);
    expect(estimateCleanParams(thick).maxStainSize).toBeGreaterThan(
      estimateCleanParams(thin).maxStainSize,
    );
  });

  it("干净白纸不做底色归一化，有阴影时强力归一化", () => {
    const clean = estimateCleanParams(syntheticPage());
    expect(clean.normalizeBackground).toBe(false);
    expect(clean.backgroundStrength).toBe(0);
    expect(clean.denoise).toBe(0);

    const shadowStats = syntheticPage({ shadow: 70 });
    expect(shadowStats.unevenness).toBeGreaterThan(40);
    const shadowed = estimateCleanParams(shadowStats);
    expect(shadowed.normalizeBackground).toBe(true);
    expect(shadowed.backgroundStrength).toBeGreaterThanOrEqual(0.8);
    expect(estimateEnhanceParams(shadowStats).clahe).toBe(true);
  });

  it("孤立黑点提高污渍灵敏度", () => {
    const plain = syntheticPage();
    const dusty = syntheticPage({ specks: true });
    expect(plain.speckRatio).toBe(0);
    expect(dusty.speckRatio).toBeGreaterThan(0.02);
    expect(estimateCleanParams(dusty).stainSensitivity).toBeGreaterThan(
      estimateCleanParams(plain).stainSensitivity,
    );
  });

  it("污渍尺寸上限小于笔画宽度，保护句号与小数点", () => {
    for (const stroke of [2, 3, 6, 9]) {
      expect(estimateCleanParams(syntheticPage({ stroke })).maxStainSize).toBeLessThan(stroke);
    }
  });

  it("边缘模糊时加大锐化", () => {
    const sharpStats = syntheticPage({ stroke: 6 });
    const blurredStats = syntheticPage({ stroke: 6, blur: 1 });
    expect(blurredStats.sharpness).toBeLessThan(sharpStats.sharpness * 0.7);
    expect(estimateEnhanceParams(blurredStats).sharpen).toBeGreaterThan(
      estimateEnhanceParams(sharpStats).sharpen,
    );
  });

  it("噪声大时提高锐化阈值、减弱锐化并启用降噪", () => {
    const quietStats = syntheticPage();
    const noisyStats = syntheticPage({ noise: 6 });
    expect(noisyStats.noise).toBeGreaterThan(3);
    const quiet = estimateEnhanceParams(quietStats);
    const noisy = estimateEnhanceParams(noisyStats);
    expect(noisy.threshold).toBeGreaterThan(quiet.threshold);
    expect(noisy.sharpen).toBeLessThan(quiet.sharpen);
    expect(estimateCleanParams(noisyStats).denoise).toBeGreaterThan(0);
  });

  it("手动字段优先，其余字段自动估算", () => {
    const stats = syntheticPage({ shadow: 70 });
    const measure = vi.fn<() => DocumentImageStats>(() => stats);
    const resolved = resolveEnhanceParams({ sharpen: 0.9, clahe: false }, measure);
    expect(measure).toHaveBeenCalledTimes(1);
    expect(resolved.params.sharpen).toBe(0.9);
    expect(resolved.params.clahe).toBe(false);
    expect(resolved.autoFields).toEqual(["radius", "threshold", "contrast"]);
    expect(resolved.params.contrast).toBe(estimateEnhanceParams(stats).contrast);
    expect(resolved.stats).toBe(stats);
  });

  it("auto: false 使用固定默认值且不测量图片", () => {
    const measure = vi.fn<() => DocumentImageStats>(() => syntheticPage());
    const resolved = resolveCleanParams({ auto: false, denoise: 0 }, measure);
    expect(measure).not.toHaveBeenCalled();
    expect(resolved.params).toEqual({ ...CLEAN_DEFAULTS, denoise: 0 });
    expect(resolved.autoFields).toEqual([]);
    expect(resolved.stats).toBeNull();
  });

  it("关闭的子步骤不估算其参数", () => {
    const measure = vi.fn<() => DocumentImageStats>(() => syntheticPage());
    const resolved = resolveCleanParams(
      { normalizeBackground: true, backgroundStrength: 0.5, removeStains: false },
      measure,
    );
    expect(measure).not.toHaveBeenCalled();
    expect(resolved.params.backgroundStrength).toBe(0.5);

    const enhance = resolveEnhanceParams({ sharpen: 0, contrast: 0.3, clahe: true }, measure);
    expect(measure).not.toHaveBeenCalled();
    expect(enhance.params.radius).toBe(ENHANCE_DEFAULTS.radius);
  });

  it("显式开启底色归一化时不会被估算为 0 强度", () => {
    const resolved = resolveCleanParams({ normalizeBackground: true }, () => syntheticPage());
    expect(resolved.params.backgroundStrength).toBeGreaterThan(0);
  });

  it("applyCleanToSurface 返回实际采用的参数", () => {
    const { surface } = createMockSurface(64, 64, (x, y) =>
      x % 8 < 2 && y > 8 && y < 56 ? [40, 40, 40] : [236, 236, 236],
    );
    const out = applyCleanToSurface(surface, { maxStainSize: 10 });
    expect(out.params.params.maxStainSize).toBe(10);
    expect(out.params.autoFields).not.toContain("maxStainSize");
    expect(out.params.stats?.width).toBe(64);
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
      Mat: Object,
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
    const runtime = { Mat: Object };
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
