import type * as ImageToolsModule from "image-tools";
import type {
  CleanOptions,
  CorrectionDiagnosticEvent,
  CropResult,
  DocumentScanDiagnostic,
  EnhanceOptions,
  ImageCorrectionMetadata,
  ImageCorrectionMode,
  OrientationStrategy,
  Point2D,
  RectBox,
  ResolvedCleanParams,
  ResolvedEnhanceParams,
  StageTimings,
} from "image-tools";

type ImageToolsApi = typeof ImageToolsModule;
interface StepDetails {
  size?: number[];
  originalSize?: number[];
  resized?: boolean;
  plan?: string | null;
  perspective?: boolean;
  rotation?: number;
  backend?: string;
  paperPaddingPixels?: number;
  angle?: number;
  applied?: boolean;
  candidate?: string | null;
  thinEdgePixels?: number;
  stainsCleaned?: number;
  params?: Partial<ResolvedCleanParams["params"] & ResolvedEnhanceParams["params"]>;
}
type ImageInput = Blob & { name?: string };
type Gesture = { target: HTMLCanvasElement; corner: boolean; index: number; start: Point2D };

type InputId =
  | "image"
  | "deskew"
  | "enableSegmentation"
  | "fine"
  | "crop"
  | "showSteps"
  | "debug"
  | "enableEnhance"
  | "autoEnhance"
  | "autoClean"
  | "sharpen"
  | "sharpenRadius"
  | "contrast"
  | "clahe"
  | "enableClean"
  | "normalizeBg"
  | "bgStrength"
  | "removeStains"
  | "stainSensitivity"
  | "maxStainSize"
  | "denoise";

type SelectId = "mode" | "orientation" | "orientationStrategy" | "limit" | "padding";

type ButtonId =
  | "apply"
  | "detect"
  | "reset"
  | "left"
  | "right"
  | "flip"
  | "recrop"
  | "save"
  | "manualCrop"
  | "undoCrop"
  | "sample"
  | "sampleDirty"
  | "warmup"
  | "runEnhanceOnly"
  | "runCleanOnly"
  | "closeDebug"
  | "stepPrev"
  | "stepNext"
  | "stepClose"
  | "zoomSource"
  | "zoomResult"
  | "imageViewerSwitch"
  | "imageViewerClose";

type PanelId =
  | "status"
  | "timingBar"
  | "timingSummary"
  | "debugPanel"
  | "details"
  | "decision"
  | "lineCounts"
  | "candidates"
  | "events"
  | "steps"
  | "stepStrip"
  | "stepViewer"
  | "stepTitle"
  | "stepBeforeCaption"
  | "stepAfterCaption"
  | "stepDetails"
  | "imageViewer"
  | "imageViewerTitle"
  | "selection"
  | "resultInfo"
  | "sourceInfo"
  | "sourcePreview"
  | "drop"
  | "sharpenVal"
  | "sharpenRadiusVal"
  | "contrastVal"
  | "bgStrengthVal"
  | "stainSensitivityVal"
  | "maxStainSizeVal"
  | "denoiseVal";

function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建 Canvas 2D 上下文");
  return ctx;
}

function drawSnapshot(canvas: HTMLCanvasElement, snapshot?: ImageData): void {
  canvas.width = snapshot ? snapshot.width : 1;
  canvas.height = snapshot ? snapshot.height : 1;
  if (snapshot) context(canvas).putImageData(snapshot, 0, 0);
}

/** Pointer position relative to `target`, normalized and clamped to [0, 1]. */
function coordinates(event: MouseEvent, target: HTMLCanvasElement): Point2D {
  const bounds = target.getBoundingClientRect();
  return [
    Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
    Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
  ];
}

function surface(w: number, h: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = w;
  canvas.height = h;
  return canvas;
}

function num(value: unknown, digits = 2): string {
  return typeof value === "number" ? String(Math.round(value * 10 ** digits) / 10 ** digits) : "—";
}

// One line of what each pipeline step decided, next to its snapshot.
function summarizeStep(event: CorrectionDiagnosticEvent): string {
  const d = (event.details || {}) as StepDetails;
  const size = Array.isArray(d.size) ? `${d.size[0]}×${d.size[1]}` : "";
  switch (event.stage) {
    case "工作分辨率":
      return d.resized
        ? `原图 ${d.originalSize?.[0]}×${d.originalSize?.[1]} → ${size}（已缩放）`
        : `保持原尺寸 ${size}（未缩放）`;
    case "几何方案":
      return `${d.plan ?? "无方案"} · ${d.perspective ? "将执行透视校正（绿框标出区域）" : "跳过透视"} · 待旋转 ${num(d.rotation)}°`;
    case "透视渲染":
      return `已透视校正 → ${size} · ${d.backend}${d.paperPaddingPixels ? ` · 补纸色 ${d.paperPaddingPixels} 像素` : ""}`;
    case "旋转":
      return `已旋转 ${num(d.angle)}° → ${size}`;
    case "自动裁剪":
      return `${d.applied ? `${d.candidate} 裁剪` : "未裁剪"} → ${size}${d.thinEdgePixels ? ` · 贴边清理 ${d.thinEdgePixels} 像素` : ""}`;
    case "底色清理": {
      const p = d.params || {};
      return `底色 ${p.normalizeBackground ? num(p.backgroundStrength) : "关"} · 污渍 ${d.stainsCleaned} 处（≤${p.maxStainSize}px）· 去噪 ${num(p.denoise)}`;
    }
    case "清晰度增强": {
      const p = d.params || {};
      return `对比度 ${num(p.contrast)}${p.clahe ? " CLAHE" : ""} · 锐化 ${num(p.sharpen)} / 半径 ${num(p.radius)} / 阈值 ${p.threshold}`;
    }
    default:
      return size;
  }
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatTimings(
  mode: string | undefined,
  backend: string | undefined,
  timings?: StageTimings,
): string {
  if (!timings) return "耗时统计：等待处理图片…";
  const parts: string[] = [];
  if (mode) parts.push(`模式=${mode}`);
  if (backend) parts.push(`渲染=${backend}`);
  if (timings.initMs !== undefined) parts.push(`初始化=${timings.initMs}ms`);
  if (timings.decodeMs !== undefined) parts.push(`解码=${timings.decodeMs}ms`);
  if (timings.skewMs !== undefined) parts.push(`倾斜=${timings.skewMs}ms`);
  if (timings.orientationMs !== undefined) parts.push(`方向=${timings.orientationMs}ms`);
  if (timings.segmentationMs !== undefined) parts.push(`分割=${timings.segmentationMs}ms`);
  if (timings.scanMs !== undefined) parts.push(`扫描=${timings.scanMs}ms`);
  if (timings.renderMs !== undefined) parts.push(`透视=${timings.renderMs}ms`);
  if (timings.cropMs !== undefined) parts.push(`裁剪=${timings.cropMs}ms`);
  if (timings.cleanMs !== undefined) parts.push(`去污=${timings.cleanMs}ms`);
  if (timings.enhanceMs !== undefined) parts.push(`增强=${timings.enhanceMs}ms`);
  if (timings.encodeMs !== undefined) parts.push(`编码=${timings.encodeMs}ms`);
  parts.push(`总耗时=${timings.totalMs}ms`);
  return `耗时统计：${parts.join(" | ")}`;
}

export function mountWorkbench(root: HTMLElement, tools: ImageToolsApi): () => void {
  function byId(id: InputId): HTMLInputElement;
  function byId(id: SelectId): HTMLSelectElement;
  function byId(id: ButtonId): HTMLButtonElement;
  function byId(
    id: "source" | "result" | "stepBefore" | "stepAfter" | "imageViewerCanvas",
  ): HTMLCanvasElement;
  function byId(id: PanelId): HTMLElement;
  function byId(id: string): HTMLElement {
    const node = root.querySelector<HTMLElement>(`#${id}`);
    if (!node) throw new Error(`界面缺少 #${id}`);
    return node;
  }

  const source = byId("source");
  const result = byId("result");
  const urlApi = window.URL || (window as Window & { webkitURL?: typeof URL }).webkitURL!;

  let file: ImageInput | undefined;
  let image: HTMLImageElement | undefined;
  let corners: Point2D[] = [];
  let diagnostic: DocumentScanDiagnostic | null = null;
  let metadata: ImageCorrectionMetadata | null = null;
  let events: CorrectionDiagnosticEvent[] = [];
  let manual = false;
  let busy = false;
  let hasResult = false;
  let selection: RectBox | null = null;
  let gesture: Gesture | null = null;
  let backup: HTMLCanvasElement | null = null;
  let disposed = false;

  const status = (message: string) => {
    byId("status").textContent = message;
  };

  const setTiming = (mode?: string, backend?: string, timings?: StageTimings) => {
    const full = formatTimings(mode, backend, timings);
    const bar = byId("timingBar");
    const summary = byId("timingSummary");
    bar.textContent = full;
    summary.title = full;
    if (!timings) {
      summary.textContent = "耗时：—";
      return;
    }
    const tag = [mode, backend].filter(Boolean).join(" · ");
    summary.textContent = tag ? `总耗时 ${timings.totalMs}ms · ${tag}` : `总耗时 ${timings.totalMs}ms`;
  };

  // Bind live slider readouts
  const sliderBindings: [InputId, PanelId][] = [
    ["sharpen", "sharpenVal"],
    ["sharpenRadius", "sharpenRadiusVal"],
    ["contrast", "contrastVal"],
    ["bgStrength", "bgStrengthVal"],
    ["stainSensitivity", "stainSensitivityVal"],
    ["maxStainSize", "maxStainSizeVal"],
    ["denoise", "denoiseVal"],
  ];
  for (const [inputId, labelId] of sliderBindings) {
    const inputEl = byId(inputId);
    const labelEl = byId(labelId);
    inputEl.addEventListener("input", () => {
      labelEl.textContent = inputEl.value;
    });
  }

  const enhanceControls = ["sharpen", "sharpenRadius", "contrast", "clahe"] as const;
  const cleanControls = [
    "normalizeBg",
    "bgStrength",
    "removeStains",
    "stainSensitivity",
    "maxStainSize",
    "denoise",
  ] as const;

  function syncAutoControls() {
    for (const id of enhanceControls) byId(id).disabled = byId("autoEnhance").checked;
    for (const id of cleanControls) byId(id).disabled = byId("autoClean").checked;
  }
  byId("autoEnhance").addEventListener("change", syncAutoControls);
  byId("autoClean").addEventListener("change", syncAutoControls);
  syncAutoControls();

  function setSlider(id: InputId, labelId: PanelId, value: number) {
    byId(id).value = String(value);
    byId(labelId).textContent = String(value);
  }

  // Show the values actually used, so switching auto off starts from them.
  function showParams(enhance?: ResolvedEnhanceParams, clean?: ResolvedCleanParams) {
    if (enhance) {
      setSlider("sharpen", "sharpenVal", enhance.params.sharpen);
      setSlider("sharpenRadius", "sharpenRadiusVal", enhance.params.radius);
      setSlider("contrast", "contrastVal", enhance.params.contrast);
      byId("clahe").checked = enhance.params.clahe;
    }
    if (clean) {
      byId("normalizeBg").checked = clean.params.normalizeBackground;
      setSlider("bgStrength", "bgStrengthVal", clean.params.backgroundStrength);
      byId("removeStains").checked = clean.params.removeStains;
      setSlider("stainSensitivity", "stainSensitivityVal", clean.params.stainSensitivity);
      setSlider("maxStainSize", "maxStainSizeVal", clean.params.maxStainSize);
      setSlider("denoise", "denoiseVal", clean.params.denoise);
    }
  }

  // Manual mode overrides only the exposed controls; threshold and stain size stay adaptive.
  function readEnhanceOptions(): EnhanceOptions {
    if (byId("autoEnhance").checked) return {};
    return {
      sharpen: Number(byId("sharpen").value),
      radius: Number(byId("sharpenRadius").value),
      contrast: Number(byId("contrast").value),
      clahe: byId("clahe").checked,
    };
  }

  function readCleanOptions(): CleanOptions {
    if (byId("autoClean").checked) return {};
    return {
      normalizeBackground: byId("normalizeBg").checked,
      backgroundStrength: Number(byId("bgStrength").value),
      removeStains: byId("removeStains").checked,
      stainSensitivity: Number(byId("stainSensitivity").value),
      maxStainSize: Number(byId("maxStainSize").value),
      denoise: Number(byId("denoise").value),
    };
  }

  function setButtons() {
    byId("image").disabled = busy;
    byId("sample").disabled = busy;
    byId("sampleDirty").disabled = busy;
    byId("warmup").disabled = busy;
    for (const id of ["apply", "detect", "reset", "zoomSource"] as const) {
      byId(id).disabled = busy || !image;
    }
    for (const id of [
      "left",
      "right",
      "flip",
      "recrop",
      "save",
      "runEnhanceOnly",
      "runCleanOnly",
      "zoomResult",
    ] as const) {
      byId(id).disabled = busy || !hasResult;
    }
    byId("manualCrop").disabled = busy || !selection || !hasResult;
    byId("undoCrop").disabled = busy || !backup;
  }

  function start(message: string) {
    busy = true;
    status(message);
    setButtons();
  }

  function end(error?: unknown) {
    if (error) status(errorText(error));
    busy = false;
    setButtons();
  }

  let previewPending: HTMLImageElement | null = null;
  function previewDetection() {
    if (
      !image ||
      manual ||
      diagnostic ||
      previewPending === image ||
      source.width < 24 ||
      source.height < 24
    ) {
      return;
    }
    const current = image;
    const preview = surface(source.width, source.height);
    previewPending = current;
    context(preview).drawImage(current, 0, 0, preview.width, preview.height);
    tools.scanDocument(preview, byId("deskew").checked).then(
      (scanned) => {
        preview.width = 1;
        preview.height = 1;
        if (previewPending !== current) return;
        previewPending = null;
        if (current !== image || manual || diagnostic) return;
        diagnostic = scanned.diagnostic;
        paint();
      },
      () => {
        preview.width = 1;
        preview.height = 1;
        if (previewPending !== current) return;
        previewPending = null;
        byId("decision").textContent = "预览检测失败";
      },
    );
  }

  let steps: CorrectionDiagnosticEvent[] = [];
  let viewing = -1;

  function renderSteps() {
    const strip = byId("stepStrip");
    strip.hidden = !byId("showSteps").checked;
    const list = byId("steps");
    steps = events.filter((event) => event.snapshot);
    list.textContent = steps.length ? "" : "处理图片后显示每一步之后的画面";
    steps.forEach((event, index) => {
      const card = document.createElement("button");
      card.className = "step";
      card.title = summarizeStep(event);
      const thumb = document.createElement("canvas");
      drawSnapshot(thumb, event.snapshot);
      const title = document.createElement("strong");
      title.textContent = `${index + 1}. ${event.stage}`;
      const time = document.createElement("span");
      time.className = "time";
      time.textContent = `+${event.elapsedMs}ms`;
      const note = document.createElement("span");
      note.className = "note";
      note.textContent = summarizeStep(event);
      card.append(thumb, title, time, note);
      card.addEventListener("click", () => openStep(index));
      list.appendChild(card);
    });
  }

  function openStep(index: number) {
    if (index < 0 || index >= steps.length) return;
    viewing = index;
    const current = steps[index];
    const previous = steps[index - 1];
    byId("stepTitle").textContent = `${index + 1} / ${steps.length} · ${current.stage}`;
    drawSnapshot(byId("stepBefore"), previous?.snapshot);
    byId("stepBefore").hidden = !previous;
    byId("stepBeforeCaption").textContent = previous
      ? `上一步：${previous.stage} · ${summarizeStep(previous)}`
      : "这是第一步，左侧没有可对比的画面";
    drawSnapshot(byId("stepAfter"), current.snapshot);
    byId("stepAfterCaption").textContent = `这一步：${current.stage} · ${summarizeStep(current)}`;
    byId("stepDetails").textContent = JSON.stringify(current.details, null, 2);
    byId("stepPrev").disabled = index === 0;
    byId("stepNext").disabled = index === steps.length - 1;
    byId("stepViewer").hidden = false;
    byId("stepClose").focus();
  }

  function closeStep() {
    if (viewing < 0) return;
    byId("stepViewer").hidden = true;
    const card = byId("steps").children[viewing] as HTMLElement | undefined;
    viewing = -1;
    card?.focus();
  }

  let viewingImage: "source" | "result" | null = null;
  function openImageViewer(which: "source" | "result") {
    if (which === "source" && !image) return;
    if (which === "result" && !hasResult) return;
    viewingImage = which;
    const targetCanvas = byId("imageViewerCanvas");
    if (which === "source" && image) {
      targetCanvas.width = image.width;
      targetCanvas.height = image.height;
      context(targetCanvas).drawImage(image, 0, 0);
      byId("imageViewerTitle").textContent =
        `原图预览 · ${file?.name || "内置测试图"} (${image.width} × ${image.height})`;
    } else {
      targetCanvas.width = result.width;
      targetCanvas.height = result.height;
      context(targetCanvas).drawImage(result, 0, 0);
      byId("imageViewerTitle").textContent =
        `处理结果预览 (${result.width} × ${result.height})`;
    }
    byId("imageViewerSwitch").disabled = !image || !hasResult;
    byId("imageViewer").hidden = false;
    byId("imageViewerClose").focus();
  }

  function closeImageViewer() {
    if (!viewingImage) return;
    const last = viewingImage;
    viewingImage = null;
    byId("imageViewer").hidden = true;
    byId(last === "source" ? "zoomSource" : "zoomResult").focus();
  }

  function describe() {
    const panel = byId("debugPanel");
    panel.hidden = !byId("debug").checked;
    renderSteps();
    // Keep metadata available for regression runners even when debug panel is hidden.
    byId("details").textContent = metadata ? JSON.stringify(metadata, null, 2) : "等待处理";
    setTiming(metadata?.processingMode, metadata?.renderBackend, metadata?.timings);
    if (panel.hidden) return;
    previewDetection();
    byId("decision").textContent = manual
      ? "手动调整四角"
      : diagnostic
        ? `${diagnostic.best.name} · ${diagnostic.reason}`
        : previewPending
          ? "正在分析预览图…"
          : "等待检测";
    byId("lineCounts").textContent = diagnostic ? diagnostic.counts : "—";
    const list = byId("candidates");
    list.textContent = diagnostic ? "" : "—";
    if (diagnostic) {
      for (const candidate of diagnostic.ranked.slice(0, 25)) {
        const row = document.createElement("p");
        row.textContent = `${candidate.name} · ${candidate.rejected || `评分 ${(candidate.score ?? 0).toFixed(3)}`}`;
        list.appendChild(row);
      }
    }
    const eventList = byId("events");
    eventList.textContent = events.length ? "" : "—";
    for (const event of events) {
      const item = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = `+${event.elapsedMs}ms ${event.source} · ${event.stage}`;
      item.appendChild(summary);
      if (event.details !== undefined) {
        const body = document.createElement("pre");
        body.textContent = JSON.stringify(event.details, null, 2);
        item.appendChild(body);
      }
      eventList.appendChild(item);
    }
  }

  function paint() {
    if (!image) return;
    const ctx = context(source);
    ctx.drawImage(image, 0, 0, source.width, source.height);

    const outline = (points: Point2D[], color: string, closed: boolean) => {
      if (!points.length) return;
      ctx.beginPath();
      ctx.strokeStyle = color;
      points.forEach((p, i) => {
        if (i === 0) ctx.moveTo(p[0] * source.width, p[1] * source.height);
        else ctx.lineTo(p[0] * source.width, p[1] * source.height);
      });
      if (closed) ctx.closePath();
      ctx.stroke();
    };

    if (byId("debug").checked && diagnostic) {
      const { w, h } = diagnostic;
      const normalize = (p: Point2D): Point2D => [p[0] / (w - 1), p[1] / (h - 1)];
      for (const line of diagnostic.lines) {
        outline([normalize(line.a), normalize(line.b)], line.paper ? "#eaa520" : "#29aaff", false);
      }
      for (const candidate of diagnostic.ranked.slice(1, 18)) {
        outline(candidate.p.map(normalize), candidate.rejected ? "#fb7272" : "#c182ff", true);
      }
    }
    ctx.lineWidth = 2;
    outline(corners, "#13ce79", true);
    ctx.fillStyle = "#13ce79";
    for (const p of corners) {
      ctx.beginPath();
      ctx.arc(p[0] * source.width, p[1] * source.height, 6, 0, Math.PI * 2);
      ctx.fill();
    }
    describe();
  }

  function resetCorners() {
    corners = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    diagnostic = null;
    manual = false;
    paint();
  }

  function clearSelection() {
    selection = null;
    byId("selection").hidden = true;
  }

  function clearBackup() {
    if (backup) {
      backup.width = 1;
      backup.height = 1;
      backup = null;
    }
  }

  function saveBackup() {
    clearBackup();
    backup = surface(result.width, result.height);
    context(backup).drawImage(result, 0, 0);
  }

  function describeResult() {
    byId("resultInfo").textContent = `${result.width} × ${result.height} · 拖出选区可手动裁剪。`;
  }

  function decode(blob: Blob): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
      const picture = new Image();
      const url = urlApi.createObjectURL(blob);
      picture.addEventListener("load", () => {
        urlApi.revokeObjectURL(url);
        resolve(picture);
      });
      picture.addEventListener("error", () => {
        urlApi.revokeObjectURL(url);
        reject(new Error("图片无法打开"));
      });
      picture.src = url;
    });
  }

  function open(input?: ImageInput) {
    if (!input || busy || disposed) return;
    start("正在读取图片…");
    decode(input).then((picture) => {
      file = input;
      image = picture;
      metadata = null;
      events = [];
      closeStep();
      hasResult = false;
      clearSelection();
      clearBackup();
      result.width = 1;
      result.height = 1;
      byId("resultInfo").textContent = "在结果图上拖出选区，可手动裁剪。";
      byId("drop").hidden = true;
      source.hidden = false;
      const factor = Math.min(1, 1200 / Math.max(image.width, image.height));
      source.width = Math.max(1, Math.round(image.width * factor));
      source.height = Math.max(1, Math.round(image.height * factor));
      byId("sourceInfo").textContent =
        `${input.name || "内置测试图"} · ${picture.width} × ${picture.height} · 拖动四角可手动调整。`;
      resetCorners();
      end();
      status("图片已载入");
      apply();
    }, end);
  }

  function detect() {
    if (!image || busy) return;
    if (source.width < 24 || source.height < 24) {
      status("图片太小，无法检测四角");
      return;
    }
    start("正在检测候选四边形…");
    previewPending = null;
    const clean = surface(source.width, source.height);
    context(clean).drawImage(image, 0, 0, clean.width, clean.height);
    tools.scanDocument(clean, byId("deskew").checked).then(
      (scanned) => {
        clean.width = 1;
        clean.height = 1;
        corners = scanned.points.map((point): Point2D => [
          point[0] / (source.width - 1),
          point[1] / (source.height - 1),
        ]);
        diagnostic = scanned.diagnostic;
        manual = false;
        paint();
        status(`检测完成 · ${scanned.diagnostic.best.name} (${scanned.diagnostic.ms}ms)`);
        end();
      },
      (error) => {
        clean.width = 1;
        clean.height = 1;
        end(error);
      },
    );
  }

  function apply() {
    if (!file || busy || disposed) return;
    const input = file;
    start("正在执行图像处理管线…");
    const direction = byId("orientation").value;
    const enableEnhance = byId("enableEnhance").checked;
    const enableClean = byId("enableClean").checked;
    const enableSegmentation = byId("enableSegmentation").checked;
    const collected: CorrectionDiagnosticEvent[] = [];
    events = collected;
    closeStep();

    tools
      .correctImageFile(input, {
        mode: byId("mode").value as ImageCorrectionMode,
        diagnostics:
          byId("showSteps").checked || byId("debug").checked
            ? { level: "verbose", snapshots: 640, onEvent: (event) => collected.push(event) }
            : false,
        orientation: direction === "auto",
        orientationStrategy: byId("orientationStrategy").value as OrientationStrategy,
        deskew: byId("deskew").checked,
        crop: byId("crop").checked,
        segmentation: enableSegmentation ? true : false,
        enhance: enableEnhance ? readEnhanceOptions() : false,
        clean: enableClean ? readCleanOptions() : false,
        tools: {
          turn: Number(direction) || 0,
          fine: Number(byId("fine").value),
          limit: Number(byId("limit").value),
          padding: Number(byId("padding").value),
          corners: manual ? corners : null,
          keepCropSource: true,
        },
      })
      .then((response) =>
        Promise.all([
          decode(response.blob || input),
          response.cropSource ? decode(response.cropSource) : null,
        ]).then(([output, before]) => {
          clearBackup();
          clearSelection();
          result.width = output.width;
          result.height = output.height;
          context(result).drawImage(output, 0, 0);
          hasResult = true;
          metadata = response.metadata;
          showParams(metadata.enhanceParams, metadata.cleanParams);
          if (before) {
            backup = surface(before.width, before.height);
            context(backup).drawImage(before, 0, 0);
          }
          describeResult();
          describe();

          let directionNote = "";
          if (direction === "auto") {
            if (!metadata.orientationAvailable) directionNote = "；方向模型不可用，可手动旋转";
            else if (
              !metadata.orientationApplied &&
              ((metadata.orientationConfidence ?? 1) < 0.6 ||
                (metadata.orientationMargin ?? 1) < 0.3 ||
                (metadata.orientationConsistency ?? 1) < 0.75)
            ) {
              directionNote = "；方向证据不足，保留原方向";
            }
          }
          const total = metadata.timings?.totalMs;
          const timeText = total !== undefined ? ` (${total}ms)` : "";
          status(
            `${response.corrected ? "处理完成" : "已使用原图"} · ${metadata.processingMode}${timeText}${directionNote}`,
          );
        }),
      )
      .then(() => {
        end();
      }, end);
  }

  function runEnhanceOnly() {
    if (!hasResult || busy) return;
    start("正在执行清晰度增强…");
    saveBackup();
    const out = tools.applyEnhanceToSurface(result, readEnhanceOptions());
    showParams(out.params);
    setTiming("canvas", out.backend, {
      enhanceMs: out.elapsedMs,
      totalMs: out.elapsedMs,
    });
    status(`清晰度增强完成 (${out.elapsedMs}ms)`);
    end();
  }

  function runCleanOnly() {
    if (!hasResult || busy) return;
    start("正在执行污渍与底色清理…");
    saveBackup();
    const out = tools.applyCleanToSurface(result, readCleanOptions());
    showParams(undefined, out.params);
    setTiming("canvas", out.backend, {
      cleanMs: out.elapsedMs,
      totalMs: out.elapsedMs,
    });
    status(`清理完成：清除 ${out.stainsCleaned} 处孤立污渍 (${out.elapsedMs}ms)`);
    end();
  }

  function replaceResult(
    x: number,
    y: number,
    w: number,
    h: number,
    angle: number,
    crop?: CropResult,
  ) {
    const next = surface(angle % 180 ? h : w, angle % 180 ? w : h);
    const ctx = context(next);
    if (angle) {
      ctx.translate(next.width / 2, next.height / 2);
      ctx.rotate((angle * Math.PI) / 180);
      ctx.translate(-w / 2, -h / 2);
    }
    ctx.drawImage(result, x, y, w, h, 0, 0, w, h);
    if (crop) {
      tools.paintFramePadding(next, crop, x, y, result.width, result.height);
      tools.cleanThinEdges(next);
    }
    saveBackup();
    result.width = next.width;
    result.height = next.height;
    context(result).drawImage(next, 0, 0);
    next.width = 1;
    next.height = 1;
    clearSelection();
    describeResult();
    setButtons();
  }

  function cropSelection() {
    if (!selection || busy) return;
    const left = Math.floor(selection[0] * result.width);
    const top = Math.floor(selection[1] * result.height);
    const right = Math.ceil(selection[2] * result.width);
    const bottom = Math.ceil(selection[3] * result.height);
    if (right - left < 4 || bottom - top < 4) {
      status("请拖出更大的裁剪选区");
      return;
    }
    replaceResult(left, top, right - left, bottom - top, 0);
    status("已裁剪选区");
  }

  function autoCrop() {
    if (busy || !hasResult) return;
    const crop = tools.cropBounds(result, Number(byId("padding").value));
    if (!crop) {
      const cleaned = tools.cleanThinEdges(result, () => {
        saveBackup();
      });
      if (cleaned) {
        clearSelection();
        describeResult();
        setButtons();
        status("已清理窄暗边，可撤销");
      } else {
        status("没有找到可靠的裁剪范围");
      }
      return;
    }
    const box = crop.box;
    const left = Math.floor((box[0] * result.width) / crop.width);
    const top = Math.floor((box[1] * result.height) / crop.height);
    const right = Math.ceil((box[2] * result.width) / crop.width);
    const bottom = Math.ceil((box[3] * result.height) / crop.height);
    if (right - left < 4 || bottom - top < 4) {
      status("没有找到可靠的裁剪范围");
      return;
    }
    replaceResult(left, top, right - left, bottom - top, 0, crop);
    status(`已重新自动裁剪 · ${crop.kind}`);
  }

  function begin(event: MouseEvent, target: HTMLCanvasElement, corner: boolean) {
    if (busy || (!corner && !hasResult) || (corner && !image)) return;
    const point = coordinates(event, target);
    let index = -1;
    let minDist = 28;
    if (corner) {
      corners.forEach((p, i) => {
        const dx = (p[0] - point[0]) * target.clientWidth;
        const dy = (p[1] - point[1]) * target.clientHeight;
        const d = Math.sqrt(dx * dx + dy * dy);
        if (d < minDist) {
          index = i;
          minDist = d;
        }
      });
    }
    if (corner && index < 0) return;
    gesture = { target, corner, index, start: point };
    event.preventDefault();
  }

  function move(event: MouseEvent) {
    if (!gesture) return;
    const point = coordinates(event, gesture.target);
    if (gesture.corner) {
      manual = true;
      corners[gesture.index] = point;
      paint();
      return;
    }
    const p = gesture.start;
    const box = byId("selection");
    selection = [
      Math.min(p[0], point[0]),
      Math.min(p[1], point[1]),
      Math.max(p[0], point[0]),
      Math.max(p[1], point[1]),
    ];
    box.style.left = `${selection[0] * 100}%`;
    box.style.top = `${selection[1] * 100}%`;
    box.style.width = `${(selection[2] - selection[0]) * 100}%`;
    box.style.height = `${(selection[3] - selection[1]) * 100}%`;
    box.hidden = false;
    setButtons();
  }

  const pointer = Boolean(window.PointerEvent);
  const onSourceDown = (event: MouseEvent) => begin(event, source, true);
  const onResultDown = (event: MouseEvent) => begin(event, result, false);
  const release = () => {
    gesture = null;
  };
  source.addEventListener(pointer ? "pointerdown" : "mousedown", onSourceDown);
  result.addEventListener(pointer ? "pointerdown" : "mousedown", onResultDown);
  document.addEventListener(pointer ? "pointermove" : "mousemove", move);
  document.addEventListener(pointer ? "pointerup" : "mouseup", release);
  document.addEventListener("pointercancel", release);

  byId("apply").addEventListener("click", apply);
  byId("detect").addEventListener("click", detect);
  byId("runEnhanceOnly").addEventListener("click", runEnhanceOnly);
  byId("runCleanOnly").addEventListener("click", runCleanOnly);
  byId("warmup").addEventListener("click", () => {
    if (busy) return;
    const t0 = performance.now();
    start("正在后台预热 OpenCV 5.0 与方向模型…");
    tools.warmupImageCorrectionWorker("standard").then(() => {
      status(`Worker 预热完成 (${Math.round(performance.now() - t0)}ms)`);
      end();
    }, end);
  });
  byId("reset").addEventListener("click", () => {
    resetCorners();
    status("已重置四角");
  });

  function updateDebug() {
    byId("debugPanel").scrollTop = 0;
    if (image) paint();
    else describe();
  }

  byId("showSteps").addEventListener("change", renderSteps);
  byId("debug").addEventListener("change", updateDebug);
  byId("closeDebug").addEventListener("click", () => {
    byId("debug").checked = false;
    updateDebug();
    byId("debug").focus();
  });

  const tabs = Array.from(root.querySelectorAll<HTMLButtonElement>(".tabs [role=tab]"));
  const tabPanels = Array.from(root.querySelectorAll<HTMLElement>(".tab-panel"));
  for (const tab of tabs) {
    tab.addEventListener("click", () => {
      for (const other of tabs) other.setAttribute("aria-selected", String(other === tab));
      for (const panel of tabPanels) panel.hidden = panel.dataset.panel !== tab.dataset.tab;
      byId("debugPanel").scrollTop = 0;
    });
  }

  byId("stepPrev").addEventListener("click", () => openStep(viewing - 1));
  byId("stepNext").addEventListener("click", () => openStep(viewing + 1));
  byId("stepClose").addEventListener("click", closeStep);
  byId("stepViewer").addEventListener("click", (event) => {
    if (event.target === byId("stepViewer")) closeStep();
  });

  byId("zoomSource").addEventListener("click", () => openImageViewer("source"));
  byId("zoomResult").addEventListener("click", () => openImageViewer("result"));
  source.addEventListener("dblclick", () => openImageViewer("source"));
  result.addEventListener("dblclick", () => openImageViewer("result"));
  byId("imageViewerSwitch").addEventListener("click", () => {
    if (!viewingImage) return;
    openImageViewer(viewingImage === "source" ? "result" : "source");
  });
  byId("imageViewerClose").addEventListener("click", closeImageViewer);
  byId("imageViewer").addEventListener("click", (event) => {
    if (event.target === byId("imageViewer")) closeImageViewer();
  });

  const handleKey = (event: KeyboardEvent) => {
    if (viewingImage) {
      if (event.key === "Escape") closeImageViewer();
      else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
        if (image && hasResult) openImageViewer(viewingImage === "source" ? "result" : "source");
      }
      return;
    }
    if (viewing >= 0) {
      if (event.key === "Escape") closeStep();
      else if (event.key === "ArrowLeft") openStep(viewing - 1);
      else if (event.key === "ArrowRight") openStep(viewing + 1);
      return;
    }
    if (event.key === "Escape" && byId("debug").checked) byId("closeDebug").click();
  };
  document.addEventListener("keydown", handleKey);

  byId("manualCrop").addEventListener("click", cropSelection);
  byId("recrop").addEventListener("click", autoCrop);
  byId("undoCrop").addEventListener("click", () => {
    if (!backup || busy) return;
    result.width = backup.width;
    result.height = backup.height;
    context(result).drawImage(backup, 0, 0);
    clearBackup();
    clearSelection();
    describeResult();
    setButtons();
    status("已撤销上一步编辑");
  });

  for (const [id, deg] of [
    ["left", -90],
    ["right", 90],
    ["flip", 180],
  ] as const) {
    byId(id).addEventListener("click", () => {
      if (!hasResult || busy) return;
      replaceResult(0, 0, result.width, result.height, deg);
      status(`已旋转 ${deg}°`);
    });
  }

  byId("save").addEventListener("click", () => {
    if (!hasResult || busy) return;
    tools.canvasToBlob(result, "image/jpeg", 0.92).then(
      (blob) => {
        const link = document.createElement("a");
        const url = urlApi.createObjectURL(blob);
        link.href = url;
        link.download = "processed.jpg";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(() => {
          urlApi.revokeObjectURL(url);
        }, 1000);
      },
      (error) => {
        status(errorText(error));
      },
    );
  });

  byId("sample").addEventListener("click", () => {
    const demo = surface(1500, 1120);
    const ctx = context(demo);
    ctx.fillStyle = "#222830";
    ctx.fillRect(0, 0, 1500, 1120);
    ctx.translate(100, 175);
    ctx.rotate(-0.075);
    ctx.fillStyle = "#faf6e8";
    ctx.fillRect(0, 0, 1250, 870);
    ctx.fillStyle = "#28291f";
    ctx.font = "bold 54px sans-serif";
    ctx.fillText("图片纠偏测试", 130, 126);
    ctx.font = "29px sans-serif";
    for (let y = 212; y < 784; y += 60) {
      ctx.fillText("测试记录     说明与金额       123.45", 120, y);
      ctx.fillRect(120, y + 10, 980, 2);
    }
    tools.canvasToBlob(demo, "image/png").then(open, (error) => status(errorText(error)));
  });

  byId("sampleDirty").addEventListener("click", () => {
    byId("enableClean").checked = true;
    byId("enableEnhance").checked = true;
    byId("autoClean").checked = false;
    syncAutoControls();
    byId("normalizeBg").checked = true;
    setSlider("bgStrength", "bgStrengthVal", 0.75);
    byId("removeStains").checked = true;
    setSlider("stainSensitivity", "stainSensitivityVal", 0.6);
    setSlider("maxStainSize", "maxStainSizeVal", 16);
    setSlider("denoise", "denoiseVal", 0.2);
    const demo = surface(1500, 1120);
    const ctx = context(demo);
    ctx.fillStyle = "#1c222a";
    ctx.fillRect(0, 0, 1500, 1120);
    ctx.translate(115, 165);
    ctx.rotate(-0.06);
    // Uneven warm shadow gradient across the paper
    const grad = ctx.createLinearGradient(0, 0, 1240, 860);
    grad.addColorStop(0, "#ede2c8");
    grad.addColorStop(0.55, "#dfd1b4");
    grad.addColorStop(1, "#bcae92");
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, 1240, 860);
    // Soft text + red stamp
    ctx.fillStyle = "#48453e";
    ctx.font = "bold 50px sans-serif";
    ctx.fillText("清晰度增强与污渍清理测试", 120, 126);
    ctx.font = "28px sans-serif";
    for (let y = 216; y < 760; y += 62) {
      ctx.fillText("票据明细     项目说明与金额       987.65", 120, y);
      ctx.fillRect(120, y + 12, 960, 2);
    }
    // Red seal (must be preserved by stain cleaner!)
    ctx.strokeStyle = "#c9302c";
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.arc(980, 680, 56, 0, Math.PI * 2);
    ctx.stroke();
    // Isolated dark specks & neutral stains
    ctx.fillStyle = "#3c3a36";
    const specks = [
      [85, 80, 4],
      [1120, 110, 5],
      [620, 165, 4],
      [1140, 420, 6],
      [75, 540, 5],
      [840, 805, 4],
      [320, 800, 6],
      [1160, 790, 4],
    ];
    for (const [sx, sy, sr] of specks) {
      ctx.beginPath();
      ctx.arc(sx, sy, sr, 0, Math.PI * 2);
      ctx.fill();
    }
    tools.canvasToBlob(demo, "image/png").then(open, (error) => status(errorText(error)));
  });

  byId("image").addEventListener("change", () => {
    const input = byId("image");
    const picked = input.files?.[0];
    input.value = "";
    if (picked) open(picked);
  });

  const drop = byId("drop");
  const sourcePreview = byId("sourcePreview");
  const bindDropTarget = (el: HTMLElement) => {
    el.addEventListener("dragover", (event) => {
      event.preventDefault();
      el.classList.add("over");
    });
    el.addEventListener("dragleave", () => {
      el.classList.remove("over");
    });
    el.addEventListener("drop", (event) => {
      event.preventDefault();
      el.classList.remove("over");
      open(event.dataTransfer?.files[0]);
    });
  };
  bindDropTarget(drop);
  bindDropTarget(sourcePreview);

  setButtons();
  status("请选择或拖入图片");

  return () => {
    disposed = true;
    previewPending = null;
    source.removeEventListener(pointer ? "pointerdown" : "mousedown", onSourceDown);
    result.removeEventListener(pointer ? "pointerdown" : "mousedown", onResultDown);
    document.removeEventListener(pointer ? "pointermove" : "mousemove", move);
    document.removeEventListener(pointer ? "pointerup" : "mouseup", release);
    document.removeEventListener("pointercancel", release);
    document.removeEventListener("keydown", handleKey);
    tools.disposeImageCorrectionWorker();
  };
}
