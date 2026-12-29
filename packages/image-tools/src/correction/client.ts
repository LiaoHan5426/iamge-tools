import { detectBrowserLowMemoryMode, getBrowserCapability } from "../core/capability.js";
import { readBlobAsArrayBuffer } from "../core/surface.js";
import { correctImageFileCompat } from "./compat.js";
import {
  createDiagnosticReporter,
  type DiagnosticReport,
  type DiagnosticReporter,
} from "./diagnostics.js";
import type {
  ImageCorrectionCapability,
  ImageCorrectionOptions,
  ImageCorrectionResult,
  OrientationPrediction,
  OrientationStrategy,
  ProcessingMode,
  WorkerPayload,
  WorkerRequest,
  WorkerResponse,
} from "./types.js";

type WorkerMode = "standard" | "low-memory";

interface WorkerState {
  worker: Worker;
  pending: Map<
    number,
    {
      resolve: (result: ImageCorrectionResult) => void;
      reject: (error: Error) => void;
      timer: ReturnType<typeof setTimeout>;
      report?: DiagnosticReport;
    }
  >;
}

const workers = new Map<WorkerMode, WorkerState>();
const WORKER_TIMEOUT = 120000;
let sequence = 0;
let generation = 0;
let lowMemoryPromise: Promise<boolean> | null = null;

export function browserImageCorrectionCapability(): ImageCorrectionCapability {
  return getBrowserCapability(typeof window !== "undefined" ? window : globalThis);
}

function stopWorker(mode: WorkerMode, state: WorkerState, error: Error): void {
  if (workers.get(mode) === state) workers.delete(mode);
  state.worker.terminate();
  state.pending.forEach((task) => {
    clearTimeout(task.timer);
    task.reject(error);
  });
  state.pending.clear();
}

const isDevServer = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);

function getWorker(mode: WorkerMode): WorkerState {
  const existing = workers.get(mode);
  if (existing) return existing;

  const worker =
    mode === "standard"
      ? new Worker(new URL("./workers/standard.worker.ts", import.meta.url), { type: "module" })
      : isDevServer
        ? new Worker(new URL("./workers/low-memory.worker.ts", import.meta.url), {
            type: "module",
          })
        : new Worker(new URL("./workers/low-memory.worker.ts", import.meta.url));

  const state: WorkerState = { worker, pending: new Map() };
  workers.set(mode, state);

  worker.addEventListener("message", ({ data }: MessageEvent<WorkerResponse>) => {
    const task = state.pending.get(data.requestId);
    if (!task) return;
    if (data.diagnostic === true) {
      task.report?.(data.stage, data.details, data.snapshot);
      return;
    }
    clearTimeout(task.timer);
    state.pending.delete(data.requestId);
    if (data.ok === true) {
      task.resolve(data.result);
    } else {
      const error = new Error(data.error || "Worker 图片纠偏失败");
      if (data.fatal) stopWorker(mode, state, error);
      task.reject(error);
    }
  });
  worker.addEventListener("error", (event) =>
    stopWorker(mode, state, new Error(event.message || "Worker 初始化失败")),
  );
  worker.addEventListener("messageerror", () =>
    stopWorker(mode, state, new Error("Worker 响应读取失败")),
  );
  return state;
}

async function webglPrediction(
  image: Blob | HTMLImageElement,
  strategy: OrientationStrategy = "fast",
  report?: DiagnosticReport,
): Promise<OrientationPrediction> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      import("./orientation/webgl.js").then((module) =>
        module.predictImageOrientationWebgl(image, strategy, report),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("方向识别超时")), 30000);
      }),
    ]);
  } catch (error) {
    report?.("主线程方向识别失败", {
      reason: error instanceof Error ? error.message : String(error),
    });
    throw error;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function dispatchToWorker(
  mode: WorkerMode,
  payload: WorkerPayload,
  transfer: Transferable[] = [],
  report?: DiagnosticReport,
): Promise<ImageCorrectionResult> {
  const state = getWorker(mode);
  const requestId = ++sequence;
  return new Promise<ImageCorrectionResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      stopWorker(mode, state, new Error("Worker 图片纠偏超时"));
    }, WORKER_TIMEOUT);
    state.pending.set(requestId, { resolve, reject, timer, report });
    try {
      state.worker.postMessage({ requestId, payload } satisfies WorkerRequest, transfer);
    } catch (error) {
      state.pending.delete(requestId);
      clearTimeout(timer);
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

async function processInWorker(
  file: Blob,
  options: ImageCorrectionOptions,
  mode: WorkerMode,
  currentGeneration: number,
  reporter: DiagnosticReporter | null,
): Promise<ImageCorrectionResult> {
  const strategy = options.orientationStrategy || "fast";
  const report = reporter?.source(mode);
  const orientationPrediction =
    mode === "low-memory" && options.orientation !== false
      ? await webglPrediction(file, strategy, report).catch(() => null)
      : null;

  const arrayBuffer = await readBlobAsArrayBuffer(file);
  if (currentGeneration !== generation) throw new Error("图片纠偏任务已终止");

  return dispatchToWorker(
    mode,
    {
      action: "correct",
      arrayBuffer,
      mimeType: file.type,
      orientationPrediction,
      orientation: options.orientation,
      orientationStrategy: strategy,
      deskew: options.deskew,
      crop: options.crop,
      tools: options.tools,
      enhance: options.enhance,
      clean: options.clean,
      segmentation: options.segmentation,
      diagnostics: reporter?.level,
      diagnosticSnapshots: reporter?.snapshotSize,
    },
    [arrayBuffer],
    report,
  );
}

// Keep decoded canvases and model inputs for only one request at a time.
let queue = Promise.resolve();

export function correctImageFile(
  file: Blob,
  options: ImageCorrectionOptions = {},
): Promise<ImageCorrectionResult> {
  if (!file || !file.size || typeof file.slice !== "function") {
    return Promise.reject(new Error("请选择非空图片文件"));
  }
  const currentGeneration = generation;
  const result = queue.then(() => processFile(file, options || {}, currentGeneration));
  queue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
}

/**
 * Optionally pre-warm OpenCV 5.0 WASM and the ONNX orientation model in the background
 * so the first real image processes immediately.
 */
export async function warmupImageCorrectionWorker(mode: WorkerMode = "standard"): Promise<void> {
  const capability = browserImageCorrectionCapability();
  if (!capability.workerSupported) return;
  if (mode === "standard" && !capability.simdSupported) return;
  await dispatchToWorker(mode, { action: "warmup" }).catch(() => undefined);
}

async function processFile(
  file: Blob,
  options: ImageCorrectionOptions,
  currentGeneration: number,
): Promise<ImageCorrectionResult> {
  if (currentGeneration !== generation) throw new Error("图片纠偏任务已终止");
  const mode = options.mode || "auto";
  if (!["auto", "standard", "low-memory", "compatibility"].includes(mode)) {
    throw new Error("未知图片纠偏模式");
  }
  const capability = browserImageCorrectionCapability();
  if (!capability.supported) throw new Error(capability.reason || "当前浏览器缺少图片纠偏能力");

  let selected = mode;
  if (mode === "auto" && !capability.workerSupported) {
    selected = "compatibility";
  } else if (mode === "auto") {
    if (!lowMemoryPromise) {
      lowMemoryPromise = Promise.resolve()
        .then(() => detectBrowserLowMemoryMode(navigator))
        .catch(() => true);
    }
    selected = capability.simdSupported && !(await lowMemoryPromise) ? "standard" : "low-memory";
  }

  const routes: ProcessingMode[] =
    selected === "standard"
      ? ["standard", "low-memory", "compatibility"]
      : selected === "low-memory"
        ? ["low-memory", "compatibility"]
        : ["compatibility"];

  const reporter = createDiagnosticReporter(options.diagnostics);
  const report = reporter?.source("client");
  report?.("路由选择", {
    requestedMode: mode,
    selected,
    routes,
    capability: {
      worker: capability.workerSupported,
      simd: capability.simdSupported,
      compatibility: capability.compatibilitySupported,
      workerReason: capability.workerReason || null,
    },
    file: { type: file.type, bytes: file.size },
  });

  const history =
    mode === "auto" && !capability.workerSupported && capability.workerReason
      ? [capability.workerReason]
      : [];
  const strategy = options.orientationStrategy || "fast";
  let lastError: unknown;

  for (const route of routes) {
    if (currentGeneration !== generation) throw new Error("图片纠偏任务已终止");
    if (
      route !== "compatibility" &&
      (!capability.workerSupported || (route === "standard" && !capability.simdSupported))
    ) {
      const reason = capability.workerReason || "浏览器缺少 WASM SIMD";
      history.push(reason);
      report?.("跳过路径", { route, reason });
      continue;
    }
    if (route === "compatibility" && !capability.compatibilitySupported) {
      report?.("跳过路径", { route, reason: "浏览器缺少 Canvas 兼容能力" });
      continue;
    }
    try {
      const routeReport = reporter?.source(route);
      const result =
        route === "compatibility"
          ? await correctImageFileCompat(
              file,
              {
                ...options,
                predictOrientation:
                  options.orientation === false
                    ? null
                    : (img) => webglPrediction(img, strategy, routeReport),
              },
              reporter,
            )
          : await processInWorker(file, options, route, currentGeneration, reporter);
      if (currentGeneration !== generation) throw new Error("图片纠偏任务已终止");
      const combinedFallback =
        [
          ...new Set([
            ...history,
            ...(result.metadata.fallbackReason ? [result.metadata.fallbackReason] : []),
          ]),
        ].join(" / ") || null;
      result.metadata = {
        processingMode: route,
        ...result.metadata,
        requestedMode: mode,
        fallbackReason: combinedFallback,
      };
      report?.("处理完成", {
        route,
        corrected: result.corrected,
        fallbackReason: combinedFallback,
        totalMs: result.metadata.timings?.totalMs,
      });
      return result;
    } catch (error) {
      lastError = error;
      const reason = error instanceof Error ? error.message : String(error);
      history.push(reason);
      report?.("路径失败", { route, reason });
    }
  }
  throw lastError instanceof Error
    ? lastError
    : new Error(history.join(" / ") || capability.reason);
}

export function disposeImageCorrectionWorker(): void {
  generation += 1;
  queue = Promise.resolve();
  workers.forEach((state, mode) => stopWorker(mode, state, new Error("图片纠偏任务已终止")));
}
