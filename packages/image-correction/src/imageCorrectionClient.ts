import { getImageCorrectionCapability } from "./imageCorrectionSupport.js";
import { detectBrowserLowMemoryMode } from "./imageCorrectionEnvironment.js";
import "./imageCorrectionV11Core.js";
import "./imageCorrectionCompat.js";
import type { BrowserScope } from "./browser.js";
import type {
  ImageCorrectionOptions,
  ImageCorrectionResult,
  OrientationPrediction,
  ProcessingMode,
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
    }
  >;
}
const workers = new Map<WorkerMode, WorkerState>();
const workerTimeout = 120000;
let sequence = 0;
let generation = 0;
let lowMemoryPromise: Promise<boolean>;

export function browserImageCorrectionCapability() {
  const native = getImageCorrectionCapability(window);
  const compat = (window as BrowserScope).imageCorrectionCompat.browserImageCorrectionCapability();
  return {
    supported: native.supported || compat.supported,
    reason: native.supported || compat.supported ? "" : native.reason,
    workerSupported: native.supported,
    workerReason: native.reason,
    simdSupported: native.simdSupported,
    compatibilitySupported: compat.supported,
  };
}

function stopWorker(mode: WorkerMode, state: WorkerState, error: Error) {
  if (workers.get(mode) === state) workers.delete(mode);
  state.worker.terminate();
  state.pending.forEach((task) => {
    clearTimeout(task.timer);
    task.reject(error);
  });
  state.pending.clear();
}

const isDevServer = Boolean((import.meta as { env?: { DEV?: boolean } }).env?.DEV);

function getWorker(mode: WorkerMode) {
  if (workers.has(mode)) return workers.get(mode);
  const worker =
    mode === "standard"
      ? new Worker(new URL("./imageCorrection.worker.ts", import.meta.url), { type: "module" })
      : isDevServer
        ? new Worker(new URL("./imageCorrectionLowMemory.worker.ts", import.meta.url), {
            type: "module",
          })
        : new Worker(new URL("./imageCorrectionLowMemory.worker.ts", import.meta.url));
  const state: WorkerState = { worker, pending: new Map() };
  workers.set(mode, state);
  worker.onmessage = ({ data }: MessageEvent<WorkerResponse>) => {
    const task = state.pending.get(data.requestId);
    if (!task || data.diagnostic === true) return;
    clearTimeout(task.timer);
    state.pending.delete(data.requestId);
    if (data.ok === true) task.resolve(data.result);
    else {
      const error = new Error(data.error || "Worker 图片纠偏失败");
      if (data.fatal) stopWorker(mode, state, error);
      task.reject(error);
    }
  };
  worker.onerror = (event) =>
    stopWorker(mode, state, new Error(event.message || "Worker 初始化失败"));
  worker.onmessageerror = () => stopWorker(mode, state, new Error("Worker 响应读取失败"));
  return state;
}

function readFile(file: Blob) {
  if (typeof file.arrayBuffer === "function") return file.arrayBuffer();
  return new Promise<ArrayBuffer>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as ArrayBuffer);
    reader.onerror = reader.onabort = () => reject(reader.error || new Error("文件读取失败"));
    reader.readAsArrayBuffer(file);
  });
}

async function webglPrediction(image: Blob | HTMLImageElement): Promise<OrientationPrediction> {
  let timer;
  try {
    return await Promise.race([
      import("./imageCorrectionWebglOrientation.js").then((module) =>
        module.predictImageOrientationWebgl(image),
      ),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error("方向识别超时")), 30000);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

async function processInWorker(
  file: Blob,
  options: ImageCorrectionOptions,
  mode: WorkerMode,
  currentGeneration: number,
) {
  const orientationPrediction =
    mode === "low-memory" && options.orientation !== false
      ? await webglPrediction(file).catch(() => null)
      : null;
  // The buffer is transferred, so a fallback reads the original File again.
  const arrayBuffer = await readFile(file);
  if (currentGeneration !== generation) throw new Error("图片纠偏任务已终止");
  const state = getWorker(mode);
  const requestId = ++sequence;
  return new Promise<ImageCorrectionResult>((resolve, reject) => {
    const timer = setTimeout(() => {
      stopWorker(mode, state, new Error("Worker 图片纠偏超时"));
    }, workerTimeout);
    state.pending.set(requestId, { resolve, reject, timer });
    try {
      state.worker.postMessage(
        {
          requestId,
          payload: {
            arrayBuffer,
            mimeType: file.type,
            orientationPrediction,
            orientation: options.orientation,
            deskew: options.deskew,
            crop: options.crop,
            tools: options.tools,
          },
        } satisfies WorkerRequest,
        [arrayBuffer],
      );
    } catch (error) {
      state.pending.delete(requestId);
      clearTimeout(timer);
      reject(error);
    }
  });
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

async function processFile(file: Blob, options: ImageCorrectionOptions, currentGeneration: number) {
  if (currentGeneration !== generation) throw new Error("图片纠偏任务已终止");
  const mode = options.mode || "auto";
  if (!["auto", "standard", "low-memory", "compatibility"].includes(mode))
    throw new Error("未知图片纠偏模式");
  const capability = browserImageCorrectionCapability();
  if (!capability.supported) throw new Error(capability.reason || "当前浏览器缺少图片纠偏能力");
  let selected = mode;
  if (mode === "auto" && !capability.workerSupported) {
    selected = "compatibility";
  } else if (mode === "auto") {
    if (!lowMemoryPromise)
      lowMemoryPromise = Promise.resolve()
        .then(() => detectBrowserLowMemoryMode(navigator))
        .catch(() => true);
    selected = capability.simdSupported && !(await lowMemoryPromise) ? "standard" : "low-memory";
  }
  const routes: ProcessingMode[] =
    selected === "standard"
      ? ["standard", "low-memory", "compatibility"]
      : selected === "low-memory"
        ? ["low-memory", "compatibility"]
        : ["compatibility"];
  const history = mode === "auto" && !capability.workerSupported ? [capability.workerReason] : [];
  let lastError;
  for (const route of routes) {
    if (currentGeneration !== generation) throw new Error("图片纠偏任务已终止");
    if (
      route !== "compatibility" &&
      (!capability.workerSupported || (route === "standard" && !capability.simdSupported))
    ) {
      history.push(capability.workerReason || "浏览器缺少 WASM SIMD");
      continue;
    }
    if (route === "compatibility" && !capability.compatibilitySupported) continue;
    try {
      const result =
        route === "compatibility"
          ? await (window as BrowserScope).imageCorrectionCompat.correctImageFile(file, {
              ...options,
              predictOrientation: options.orientation === false ? null : webglPrediction,
            })
          : await processInWorker(file, options, route, currentGeneration);
      if (currentGeneration !== generation) throw new Error("图片纠偏任务已终止");
      result.metadata = {
        processingMode: route,
        ...result.metadata,
        requestedMode: mode,
        fallbackReason: [...new Set(history)].join(" / ") || null,
      };
      return result;
    } catch (error) {
      lastError = error;
      history.push(error.message);
    }
  }
  throw lastError || new Error(history.join(" / ") || capability.reason);
}

export function disposeImageCorrectionWorker() {
  generation++;
  queue = Promise.resolve();
  workers.forEach((state, mode) => stopWorker(mode, state, new Error("图片纠偏任务已终止")));
}
