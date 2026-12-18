import type {
  ImageCorrectionClient as Client,
  ImageCorrectionMetadata as Metadata,
  ImageCorrectionMode as Mode,
} from "image-correction";

type Point = [number, number];
type Rect = [number, number, number, number];
type ImageInput = Blob & { name?: string };
type Candidate = { name: string; p: Point[]; rejected?: string; score: number };
type Diagnostic = {
  w: number;
  h: number;
  counts: string;
  reason: string;
  best: Candidate;
  ranked: Candidate[];
  lines: { a: Point; b: Point; paper?: boolean }[];
};
type Crop = { box: Rect; width: number; height: number; kind: string };
type Core = {
  detect(
    canvas: HTMLCanvasElement,
    deskew: boolean,
    callback: (error: unknown, points: Point[], report: Diagnostic) => void,
  ): void;
  encode(canvas: HTMLCanvasElement, type: string): Promise<Blob>;
  cropBounds(canvas: HTMLCanvasElement, padding: number): Crop | false;
  paintFramePadding(
    canvas: HTMLCanvasElement,
    crop: Crop,
    x: number,
    y: number,
    width: number,
    height: number,
  ): void;
  cleanThinEdges(canvas: HTMLCanvasElement, before?: () => void): boolean;
};
type RuntimeWindow = Window & {
  imageCorrectionV11Core?: Core;
  webkitURL?: typeof URL;
};
type Gesture = { target: HTMLCanvasElement; corner: boolean; index: number; start: Point };
type InputId = "image" | "deskew" | "fine" | "crop" | "debug";
type SelectId = "mode" | "orientation" | "limit" | "padding";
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
  | "closeDebug";
type PanelId =
  | "status"
  | "debugPanel"
  | "details"
  | "decision"
  | "lineCounts"
  | "candidates"
  | "selection"
  | "resultInfo"
  | "sourceInfo"
  | "drop";

function context(canvas: HTMLCanvasElement): CanvasRenderingContext2D {
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("无法创建 Canvas 2D 上下文");
  return ctx;
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function mountWorkbench(root: HTMLElement, client: Client): () => void {
  const runtime = window as RuntimeWindow;
  function byId(id: InputId): HTMLInputElement;
  function byId(id: SelectId): HTMLSelectElement;
  function byId(id: ButtonId): HTMLButtonElement;
  function byId(id: "source" | "result"): HTMLCanvasElement;
  function byId(id: PanelId): HTMLElement;
  function byId(id: string): HTMLElement {
    const node = root.querySelector<HTMLElement>(`#${id}`);
    if (!node) throw new Error(`界面缺少 #${id}`);
    return node;
  }
  const source = byId("source"),
    result = byId("result"),
    urlApi = window.URL || runtime.webkitURL!;
  if (!runtime.imageCorrectionV11Core) throw new Error("无法加载图片纠偏组件");
  const core = runtime.imageCorrectionV11Core;
  let file: ImageInput | undefined, image: HTMLImageElement | undefined;
  let corners: Point[] = [];
  let diagnostic: Diagnostic | null = null,
    metadata: Metadata | null = null;
  let manual = false,
    busy = false,
    hasResult = false;
  let selection: Rect | null = null,
    gesture: Gesture | null = null,
    backup: HTMLCanvasElement | null = null;
  let disposed = false;
  function status(message: string) {
    byId("status").textContent = message;
  }
  function surface(w: number, h: number) {
    var canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    return canvas;
  }
  function setButtons() {
    byId("image").disabled = busy;
    byId("sample").disabled = busy;
    (["apply", "detect", "reset"] as const).forEach(function (id) {
      byId(id).disabled = busy || !image;
    });
    (["left", "right", "flip", "recrop", "save"] as const).forEach(function (id) {
      byId(id).disabled = busy || !hasResult;
    });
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
    )
      return;
    var current = image,
      preview = surface(source.width, source.height);
    previewPending = current;
    context(preview).drawImage(current, 0, 0, preview.width, preview.height);
    core.detect(preview, byId("deskew").checked, function (error, points, report) {
      preview.width = preview.height = 1;
      if (previewPending !== current) return;
      previewPending = null;
      if (current !== image || manual || diagnostic) return;
      if (error) {
        byId("decision").textContent = "预览检测失败";
        return;
      }
      diagnostic = report;
      paint();
    });
  }
  function describe() {
    var panel = byId("debugPanel");
    panel.hidden = !byId("debug").checked;
    // Keep metadata available for the regression runner even when the panel is closed.
    byId("details").textContent = metadata ? JSON.stringify(metadata, null, 2) : "等待处理";
    if (panel.hidden) return;
    previewDetection();
    byId("decision").textContent = manual
      ? "手动调整四角"
      : diagnostic
        ? diagnostic.best.name + " · " + diagnostic.reason
        : previewPending
          ? "正在分析预览图…"
          : "等待检测";
    byId("lineCounts").textContent = diagnostic ? diagnostic.counts : "—";
    var list = byId("candidates");
    list.textContent = diagnostic ? "" : "—";
    if (diagnostic)
      diagnostic.ranked.slice(0, 25).forEach(function (candidate) {
        var row = document.createElement("p");
        row.textContent =
          candidate.name + " · " + (candidate.rejected || "评分 " + candidate.score.toFixed(3));
        list.appendChild(row);
      });
  }
  function paint() {
    if (!image) return;
    var ctx = context(source);
    ctx.drawImage(image, 0, 0, source.width, source.height);
    function outline(points: Point[], color: string, closed: boolean) {
      if (!points.length) return;
      ctx.beginPath();
      ctx.strokeStyle = color;
      points.forEach(function (p, i) {
        ctx[i ? "lineTo" : "moveTo"](p[0] * source.width, p[1] * source.height);
      });
      if (closed) ctx.closePath();
      ctx.stroke();
    }
    if (byId("debug").checked && diagnostic) {
      const { w, h } = diagnostic;
      var normalize = function (p: Point): Point {
        return [p[0] / (w - 1), p[1] / (h - 1)];
      };
      diagnostic.lines.forEach(function (line) {
        outline([normalize(line.a), normalize(line.b)], line.paper ? "#eaa520" : "#29aaff", false);
      });
      diagnostic.ranked.slice(1, 18).forEach(function (candidate) {
        outline(candidate.p.map(normalize), candidate.rejected ? "#fb7272" : "#c182ff", true);
      });
    }
    ctx.lineWidth = 2;
    outline(corners, "#13ce79", true);
    ctx.fillStyle = "#13ce79";
    corners.forEach(function (p) {
      ctx.beginPath();
      ctx.arc(p[0] * source.width, p[1] * source.height, 6, 0, Math.PI * 2);
      ctx.fill();
    });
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
      backup.width = backup.height = 1;
      backup = null;
    }
  }
  function describeResult() {
    byId("resultInfo").textContent =
      result.width + " × " + result.height + " · 拖出选区可手动裁剪。";
  }
  function decode(blob: Blob): Promise<HTMLImageElement> {
    return new Promise(function (resolve, reject) {
      var picture = new Image(),
        url = urlApi.createObjectURL(blob);
      picture.onload = function () {
        urlApi.revokeObjectURL(url);
        resolve(picture);
      };
      picture.onerror = function () {
        urlApi.revokeObjectURL(url);
        reject(new Error("图片无法打开"));
      };
      picture.src = url;
    });
  }
  function open(input?: ImageInput) {
    if (!input || busy || disposed) return;
    start("正在读取图片…");
    decode(input).then(function (picture) {
      file = input;
      image = picture;
      metadata = null;
      hasResult = false;
      clearSelection();
      clearBackup();
      result.width = result.height = 1;
      byId("resultInfo").textContent = "在结果图上拖出选区，可手动裁剪。";
      var factor = Math.min(1, 1200 / Math.max(image.width, image.height));
      source.width = Math.max(1, Math.round(image.width * factor));
      source.height = Math.max(1, Math.round(image.height * factor));
      byId("sourceInfo").textContent =
        (input.name || "内置测试图") +
        " · " +
        picture.width +
        " × " +
        picture.height +
        " · 拖动四角可手动调整。";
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
    var clean = surface(source.width, source.height);
    context(clean).drawImage(image, 0, 0, clean.width, clean.height);
    core.detect(clean, byId("deskew").checked, function (error, points, report) {
      clean.width = clean.height = 1;
      if (error) {
        end(error);
        return;
      }
      corners = points.map(function (point) {
        return [point[0] / (source.width - 1), point[1] / (source.height - 1)];
      });
      diagnostic = report;
      manual = false;
      paint();
      status("检测完成 · " + report.best.name);
      end();
    });
  }
  function apply() {
    if (!file || busy || disposed) return;
    const input = file;
    start("正在调用图片纠偏组件…");
    var direction = byId("orientation").value;
    client
      .correctImageFile(input, {
        mode: byId("mode").value as Mode,
        orientation: direction === "auto",
        deskew: byId("deskew").checked,
        crop: byId("crop").checked,
        tools: {
          turn: Number(direction) || 0,
          fine: Number(byId("fine").value),
          limit: Number(byId("limit").value),
          padding: Number(byId("padding").value),
          corners: manual ? corners : null,
          keepCropSource: true,
        },
      })
      .then(function (response) {
        return Promise.all([
          decode(response.blob || input),
          response.cropSource ? decode(response.cropSource) : null,
        ]).then(function (images) {
          var output = images[0],
            before = images[1];
          clearBackup();
          clearSelection();
          result.width = output.width;
          result.height = output.height;
          context(result).drawImage(output, 0, 0);
          hasResult = true;
          metadata = response.metadata;
          if (before) {
            backup = surface(before.width, before.height);
            context(backup).drawImage(before, 0, 0);
          }
          describeResult();
          describe();
          var directionNote = "";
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
          status(
            (response.corrected ? "处理完成" : "已使用原图") +
              " · " +
              metadata.processingMode +
              directionNote,
          );
        });
      })
      .then(function () {
        end();
      }, end);
  }
  function replaceResult(x: number, y: number, w: number, h: number, angle: number, crop?: Crop) {
    var next = surface(angle % 180 ? h : w, angle % 180 ? w : h),
      ctx = context(next);
    if (angle) {
      ctx.translate(next.width / 2, next.height / 2);
      ctx.rotate((angle * Math.PI) / 180);
      ctx.translate(-w / 2, -h / 2);
    }
    ctx.drawImage(result, x, y, w, h, 0, 0, w, h);
    if (crop) {
      core.paintFramePadding(next, crop, x, y, result.width, result.height);
      core.cleanThinEdges(next);
    }
    clearBackup();
    backup = surface(result.width, result.height);
    context(backup).drawImage(result, 0, 0);
    result.width = next.width;
    result.height = next.height;
    context(result).drawImage(next, 0, 0);
    next.width = next.height = 1;
    clearSelection();
    describeResult();
    setButtons();
  }
  function cropSelection() {
    if (!selection || busy) return;
    var left = Math.floor(selection[0] * result.width),
      top = Math.floor(selection[1] * result.height);
    var right = Math.ceil(selection[2] * result.width),
      bottom = Math.ceil(selection[3] * result.height);
    if (right - left < 4 || bottom - top < 4) {
      status("请拖出更大的裁剪选区");
      return;
    }
    replaceResult(left, top, right - left, bottom - top, 0);
    status("已裁剪选区");
  }
  function autoCrop() {
    if (busy || !hasResult) return;
    var crop = core.cropBounds(result, Number(byId("padding").value));
    if (!crop) {
      var cleaned = core.cleanThinEdges(result, function () {
        clearBackup();
        backup = surface(result.width, result.height);
        context(backup).drawImage(result, 0, 0);
      });
      if (cleaned) {
        clearSelection();
        describeResult();
        setButtons();
        status("已清理窄暗边，可撤销");
      } else status("没有找到可靠的裁剪范围");
      return;
    }
    var box = crop.box;
    var left = Math.floor((box[0] * result.width) / crop.width),
      top = Math.floor((box[1] * result.height) / crop.height);
    var right = Math.ceil((box[2] * result.width) / crop.width),
      bottom = Math.ceil((box[3] * result.height) / crop.height);
    if (right - left < 4 || bottom - top < 4) {
      status("没有找到可靠的裁剪范围");
      return;
    }
    replaceResult(left, top, right - left, bottom - top, 0, crop);
    status("已重新自动裁剪 · " + crop.kind);
  }
  function coordinates(event: MouseEvent, target: HTMLCanvasElement): Point {
    var bounds = target.getBoundingClientRect();
    return [
      Math.max(0, Math.min(1, (event.clientX - bounds.left) / bounds.width)),
      Math.max(0, Math.min(1, (event.clientY - bounds.top) / bounds.height)),
    ];
  }
  function begin(event: MouseEvent, target: HTMLCanvasElement, corner: boolean) {
    if (busy || (!corner && !hasResult) || (corner && !image)) return;
    var point = coordinates(event, target),
      index = -1,
      distance = 28;
    if (corner)
      corners.forEach(function (p, i) {
        var dx = (p[0] - point[0]) * target.clientWidth,
          dy = (p[1] - point[1]) * target.clientHeight;
        var d = Math.sqrt(dx * dx + dy * dy);
        if (d < distance) {
          index = i;
          distance = d;
        }
      });
    if (corner && index < 0) return;
    gesture = { target: target, corner: corner, index: index, start: point };
    event.preventDefault();
  }
  function move(event: MouseEvent) {
    if (!gesture) return;
    var point = coordinates(event, gesture.target);
    if (gesture.corner) {
      manual = true;
      corners[gesture.index] = point;
      paint();
      return;
    }
    var p = gesture.start,
      box = byId("selection");
    selection = [
      Math.min(p[0], point[0]),
      Math.min(p[1], point[1]),
      Math.max(p[0], point[0]),
      Math.max(p[1], point[1]),
    ];
    box.style.left = selection[0] * 100 + "%";
    box.style.top = selection[1] * 100 + "%";
    box.style.width = (selection[2] - selection[0]) * 100 + "%";
    box.style.height = (selection[3] - selection[1]) * 100 + "%";
    box.hidden = false;
    setButtons();
  }
  var pointer = Boolean(window.PointerEvent);
  source.addEventListener(pointer ? "pointerdown" : "mousedown", function (event) {
    begin(event, source, true);
  });
  result.addEventListener(pointer ? "pointerdown" : "mousedown", function (event) {
    begin(event, result, false);
  });
  document.addEventListener(pointer ? "pointermove" : "mousemove", move);
  const release = () => {
    gesture = null;
  };
  document.addEventListener(pointer ? "pointerup" : "mouseup", release);
  document.addEventListener("pointercancel", release);
  byId("apply").onclick = apply;
  byId("detect").onclick = detect;
  byId("reset").onclick = function () {
    resetCorners();
    status("已重置四角");
  };
  function updateDebug() {
    byId("debugPanel").scrollTop = 0;
    if (image) paint();
    else describe();
  }
  byId("debug").onchange = updateDebug;
  byId("closeDebug").onclick = function () {
    byId("debug").checked = false;
    updateDebug();
    byId("debug").focus();
  };
  function handleKey(event: KeyboardEvent) {
    if (event.key === "Escape" && byId("debug").checked) byId("closeDebug").click();
  }
  document.addEventListener("keydown", handleKey);
  byId("manualCrop").onclick = cropSelection;
  byId("recrop").onclick = autoCrop;
  byId("undoCrop").onclick = function () {
    if (!backup || busy) return;
    result.width = backup.width;
    result.height = backup.height;
    context(result).drawImage(backup, 0, 0);
    clearBackup();
    clearSelection();
    describeResult();
    setButtons();
    status("已撤销上一步编辑");
  };
  (
    [
      ["left", -90],
      ["right", 90],
      ["flip", 180],
    ] as const
  ).forEach(function (action) {
    byId(action[0]).onclick = function () {
      if (!hasResult || busy) return;
      replaceResult(0, 0, result.width, result.height, action[1]);
      status("已旋转 " + action[1] + "°");
    };
  });
  byId("save").onclick = function () {
    if (!hasResult || busy) return;
    core.encode(result, "image/jpeg").then(
      function (blob) {
        var link = document.createElement("a"),
          url = urlApi.createObjectURL(blob);
        link.href = url;
        link.download = "corrected.jpg";
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
        setTimeout(function () {
          urlApi.revokeObjectURL(url);
        }, 1000);
      },
      function (error) {
        status(error.message);
      },
    );
  };
  byId("sample").onclick = function () {
    var demo = surface(1500, 1120),
      ctx = context(demo);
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
    for (var y = 212; y < 784; y += 60) {
      ctx.fillText("测试记录     说明与金额       123.45", 120, y);
      ctx.fillRect(120, y + 10, 980, 2);
    }
    core.encode(demo, "image/png").then(open, function (error) {
      status(error.message);
    });
  };
  byId("image").onchange = function () {
    const input = byId("image");
    const picked = input.files?.[0];
    input.value = "";
    if (picked) open(picked);
  };
  var drop = byId("drop");
  drop.ondragover = function (event) {
    event.preventDefault();
    drop.className = "over";
  };
  drop.ondragleave = function () {
    drop.className = "";
  };
  drop.ondrop = function (event) {
    event.preventDefault();
    drop.className = "";
    open(event.dataTransfer?.files[0]);
  };
  setButtons();
  status("请选择或拖入图片");

  return () => {
    disposed = true;
    previewPending = null;
    document.removeEventListener(pointer ? "pointermove" : "mousemove", move);
    document.removeEventListener(pointer ? "pointerup" : "mouseup", release);
    document.removeEventListener("pointercancel", release);
    document.removeEventListener("keydown", handleKey);
    client.disposeImageCorrectionWorker();
  };
}
