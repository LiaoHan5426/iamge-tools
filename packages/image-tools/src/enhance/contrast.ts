import type { CV as OpenCv } from "@techstark/opencv-js";
import { getContext2d } from "../core/surface.js";
import type { CanvasSurface } from "../core/types.js";

export interface ContrastParams {
  strength: number;
  clahe: boolean;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return value | 0;
}

interface ClaheInstance {
  apply(src: unknown, dst: unknown): void;
  delete(): void;
}

export function applyContrast(
  surface: CanvasSurface,
  params: ContrastParams,
  cv?: OpenCv | null,
): "opencv" | "js" {
  const strength = Math.max(0, Math.min(1.5, params.strength));
  if (strength <= 0.001) return cv ? "opencv" : "js";

  const ctx = getContext2d(surface, true);
  const { width, height } = surface;
  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;

  const createClaheFn =
    cv && typeof cv.createCLAHE === "function"
      ? (clip: number, grid: InstanceType<OpenCv["Size"]>) =>
          cv.createCLAHE(clip, grid) as ClaheInstance
      : cv && typeof cv.CLAHE === "function"
        ? (clip: number, grid: InstanceType<OpenCv["Size"]>) =>
            new cv.CLAHE(clip, grid) as unknown as ClaheInstance
        : null;

  const canClahe =
    params.clahe &&
    cv &&
    createClaheFn &&
    typeof cv.cvtColor === "function" &&
    typeof cv.split === "function" &&
    typeof cv.merge === "function";

  if (canClahe && cv && createClaheFn) {
    const rgba = cv.matFromImageData(imageData);
    const rgb = new cv.Mat();
    const lab = new cv.Mat();
    const channels = new cv.MatVector();
    const enhancedL = new cv.Mat();
    const mergedLab = new cv.Mat();
    const mergedRgb = new cv.Mat();
    const outRgba = new cv.Mat();
    const clipLimit = 1.1 + strength * 1.4;
    const grid = new cv.Size(8, 8);
    const clahe = createClaheFn(clipLimit, grid);

    try {
      cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
      cv.cvtColor(rgb, lab, cv.COLOR_RGB2Lab);
      cv.split(lab, channels);
      const lChannel = channels.get(0);
      try {
        clahe.apply(lChannel, enhancedL);
        channels.set(0, enhancedL);
        cv.merge(channels, mergedLab);
      } finally {
        lChannel.delete();
      }
      cv.cvtColor(mergedLab, mergedRgb, cv.COLOR_Lab2RGB);
      cv.cvtColor(mergedRgb, outRgba, cv.COLOR_RGB2RGBA);

      const blend = Math.min(1, strength);
      const outData = outRgba.data;
      for (let i = 0; i < data.length; i += 4) {
        const r = data[i];
        const gVal = data[i + 1];
        const b = data[i + 2];
        const origLum = (r * 77 + gVal * 150 + b * 29) >> 8;
        // Protect bright flat white paper from CLAHE tile-noise darkening
        const paperWeight = origLum >= 240 ? 0 : origLum <= 205 ? 1 : (240 - origLum) / 35;
        if (paperWeight <= 0) continue;
        const wBlend = blend * paperWeight;
        const invW = 1 - wBlend;
        let nr = clampByte(r * invW + outData[i] * wBlend);
        let ng = clampByte(gVal * invW + outData[i + 1] * wBlend);
        let nb = clampByte(b * invW + outData[i + 2] * wBlend);
        if (origLum >= 195) {
          if (nr < r) nr = r;
          if (ng < gVal) ng = gVal;
          if (nb < b) nb = b;
        }
        data[i] = nr;
        data[i + 1] = ng;
        data[i + 2] = nb;
      }
      ctx.putImageData(imageData, 0, 0);
      return "opencv";
    } catch {
      // Fallback to pure-TS histogram stretch if LAB/CLAHE fails in a specific build.
    } finally {
      clahe.delete();
      rgba.delete();
      rgb.delete();
      lab.delete();
      channels.delete();
      enhancedL.delete();
      mergedLab.delete();
      mergedRgb.delete();
      outRgba.delete();
    }
  }

  // Pure-TS percentile contrast stretch (IE11 safe, preserves color ratios).
  const hist = new Uint32Array(256);
  const pixelCount = width * height;
  for (let i = 0; i < data.length; i += 4) {
    const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
    hist[lum] += 1;
  }

  const lowTarget = Math.floor(pixelCount * 0.015);
  const highTarget = Math.floor(pixelCount * 0.985);
  let low = 0;
  let high = 255;
  let acc = 0;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v];
    if (acc >= lowTarget) {
      low = v;
      break;
    }
  }
  acc = 0;
  for (let v = 0; v < 256; v += 1) {
    acc += hist[v];
    if (acc >= highTarget) {
      high = v;
      break;
    }
  }

  const span = Math.max(16, high - low);
  const blend = Math.min(1, strength);
  const invBlend = 1 - blend;
  const lut = new Uint8Array(256);
  for (let v = 0; v < 256; v += 1) {
    const stretched = ((v - low) * 255) / span;
    lut[v] = clampByte(v * invBlend + clampByte(stretched) * blend);
  }

  for (let i = 0; i < data.length; i += 4) {
    data[i] = lut[data[i]];
    data[i + 1] = lut[data[i + 1]];
    data[i + 2] = lut[data[i + 2]];
  }
  ctx.putImageData(imageData, 0, 0);
  return "js";
}
