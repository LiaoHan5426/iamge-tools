import { getContext2d } from "./surface.js";
import type { CanvasSurface } from "./types.js";

/**
 * Measurements that drive automatic clean / enhance parameters.
 * Tone values are luminance 0..255; sizes are pixels at the measured resolution.
 */
export interface DocumentImageStats {
  width: number;
  height: number;
  /** Typical paper brightness (median of per-tile 90th percentiles). */
  paperLevel: number;
  /** Typical stroke-core brightness (25th percentile of pixels clearly darker than local paper). */
  inkLevel: number;
  /** `paperLevel - inkLevel`; near zero when no text was found. */
  contrast: number;
  /** Spread of per-tile paper brightness: shadows and lighting gradients. */
  unevenness: number;
  /** Chroma of the average paper colour: yellowing or colour cast. */
  paperTint: number;
  /** Fraction of pixels that are ink. */
  inkCoverage: number;
  /** Median dark run length across text, i.e. stroke width. 0 when unknown. */
  strokeWidth: number;
  /** Typical one-pixel edge step relative to `contrast` (0..1), about 1 / edge width in pixels. */
  sharpness: number;
  /** Noise standard deviation measured on flat paper. */
  noise: number;
  /** Share of dark pixels in specks thinner than a stroke, sitting alone on clean paper. */
  speckRatio: number;
}

const GLOBAL_SAMPLES = 250000;
const TILE_GRID = 12;
const WINDOW_SIDE = 256;
const WINDOW_GRID = 4;
const INK_WINDOWS = 4;
const FLAT_WINDOWS = 3;
const MIN_INK_DELTA = 40;

interface Window {
  x: number;
  y: number;
  ink: number;
}

const luma = (data: Uint8ClampedArray, j: number): number =>
  (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;

function histogramPercentile(hist: Uint32Array, total: number, ratio: number): number {
  const target = total * ratio;
  let acc = 0;
  for (let v = 0; v < hist.length; v += 1) {
    acc += hist[v];
    if (acc >= target) return v;
  }
  return hist.length - 1;
}

function listPercentile(values: number[], ratio: number): number {
  if (!values.length) return 0;
  const sorted = [...values];
  sorted.sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * ratio))];
}

const round = (value: number, digits = 2): number => {
  const k = 10 ** digits;
  return Math.round(value * k) / k;
};

export function measureDocumentPixels(
  data: Uint8ClampedArray,
  width: number,
  height: number,
): DocumentImageStats {
  const step = Math.max(1, Math.floor(Math.sqrt((width * height) / GLOBAL_SAMPLES)));
  const tileW = Math.max(1, Math.ceil(width / TILE_GRID));
  const tileH = Math.max(1, Math.ceil(height / TILE_GRID));
  const tilesX = Math.ceil(width / tileW);
  const tilesY = Math.ceil(height / tileH);
  const tileHists = Array.from({ length: tilesX * tilesY }, () => new Uint32Array(256));
  const tileCounts = new Uint32Array(tilesX * tilesY);

  for (let y = 0; y < height; y += step) {
    const row = Math.floor(y / tileH) * tilesX;
    for (let x = 0; x < width; x += step) {
      const t = row + Math.floor(x / tileW);
      tileHists[t][luma(data, (y * width + x) * 4)] += 1;
      tileCounts[t] += 1;
    }
  }

  const tilePaper = new Uint8Array(tilesX * tilesY);
  const paperLevels: number[] = [];
  for (let t = 0; t < tilePaper.length; t += 1) {
    if (tileCounts[t] < 16) continue;
    tilePaper[t] = histogramPercentile(tileHists[t], tileCounts[t], 0.9);
    paperLevels.push(tilePaper[t]);
  }
  const paperLevel = paperLevels.length ? listPercentile(paperLevels, 0.5) : 255;
  const unevenness = listPercentile(paperLevels, 0.95) - listPercentile(paperLevels, 0.1);

  const inkHist = new Uint32Array(256);
  let samples = 0;
  let dark = 0;
  let paperCount = 0;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let y = 0; y < height; y += step) {
    const row = Math.floor(y / tileH) * tilesX;
    for (let x = 0; x < width; x += step) {
      const j = (y * width + x) * 4;
      const v = luma(data, j);
      const ref = tilePaper[row + Math.floor(x / tileW)];
      samples += 1;
      if (v >= ref - 12) {
        paperCount += 1;
        sumR += data[j];
        sumG += data[j + 1];
        sumB += data[j + 2];
      } else if (v <= ref - MIN_INK_DELTA) {
        dark += 1;
        inkHist[v] += 1;
      }
    }
  }
  // The darker quarter is the stroke core; the median would mostly be anti-aliased edges.
  const inkLevel = dark ? histogramPercentile(inkHist, dark, 0.25) : paperLevel;
  const contrast = Math.max(0, paperLevel - inkLevel);
  const paperTint = paperCount
    ? Math.max(sumR, sumG, sumB) / paperCount - Math.min(sumR, sumG, sumB) / paperCount
    : 0;

  const side = Math.min(WINDOW_SIDE, width, height);
  const inkThreshold = paperLevel - Math.max(MIN_INK_DELTA, contrast * 0.5);
  const windows: Window[] = [];
  for (let gy = 0; gy < WINDOW_GRID; gy += 1) {
    for (let gx = 0; gx < WINDOW_GRID; gx += 1) {
      const x0 = Math.round(((width - side) * gx) / (WINDOW_GRID - 1));
      const y0 = Math.round(((height - side) * gy) / (WINDOW_GRID - 1));
      let ink = 0;
      let count = 0;
      for (let y = y0; y < y0 + side; y += 2) {
        for (let x = x0; x < x0 + side; x += 2) {
          count += 1;
          if (luma(data, (y * width + x) * 4) < inkThreshold) ink += 1;
        }
      }
      windows.push({ x: x0, y: y0, ink: count ? ink / count : 0 });
    }
  }
  windows.sort((a, b) => b.ink - a.ink);
  const inkWindows = windows.slice(0, INK_WINDOWS).filter((win) => win.ink >= 0.01);
  const flatWindows = windows.slice(-FLAT_WINDOWS);

  const mid = (paperLevel + inkLevel) / 2;
  const runHist = new Uint32Array(64);
  let runs = 0;
  const stepHist = new Uint32Array(256);
  let steps = 0;
  const minStep = Math.max(6, contrast * 0.2);
  const darkBound = paperLevel - Math.max(MIN_INK_DELTA, contrast * 0.4);
  const cleanBound = paperLevel - Math.max(20, contrast * 0.25);
  let darkPixels = 0;
  let isolated = 0;

  if (contrast >= 20) {
    for (const win of inkWindows) {
      for (let pass = 0; pass < 2; pass += 1) {
        for (let a = 0; a < side; a += 2) {
          let run = 0;
          for (let b = 0; b <= side; b += 1) {
            const x = win.x + (pass === 0 ? b : a);
            const y = win.y + (pass === 0 ? a : b);
            const inside = b < side && luma(data, (y * width + x) * 4) < mid;
            if (inside) {
              run += 1;
            } else if (run) {
              if (run < runHist.length) {
                runHist[run] += 1;
                runs += 1;
              }
              run = 0;
            }
          }
        }
      }
      for (let y = win.y; y < win.y + side - 1; y += 1) {
        for (let x = win.x; x < win.x + side - 1; x += 1) {
          const i = (y * width + x) * 4;
          const v = luma(data, i);
          const d = Math.max(
            Math.abs(luma(data, i + 4) - v),
            Math.abs(luma(data, i + width * 4) - v),
          );
          if (d >= minStep) {
            stepHist[d] += 1;
            steps += 1;
          }
        }
      }
    }
  }
  const strokeWidth = runs ? histogramPercentile(runHist, runs, 0.5) : 0;
  // An edge spread over w pixels contributes w steps of contrast / w, so the median is ~1 / w.
  const sharpness =
    steps && contrast ? Math.min(1, histogramPercentile(stepHist, steps, 0.5) / contrast) : 0;

  if (contrast >= 20) {
    // Any pixel of a dot at least a stroke wide has ink within this radius in some direction,
    // so punctuation and i-dots are not counted; only dust thinner than a stroke is.
    const r = Math.max(2, Math.round(strokeWidth * 0.6));
    const ring = [
      [r, 0],
      [-r, 0],
      [0, r],
      [0, -r],
      [r, r],
      [r, -r],
      [-r, r],
      [-r, -r],
    ];
    for (const win of inkWindows) {
      for (let y = Math.max(r, win.y); y < Math.min(height - r, win.y + side); y += 1) {
        for (let x = Math.max(r, win.x); x < Math.min(width - r, win.x + side); x += 1) {
          const j = (y * width + x) * 4;
          if (luma(data, j) >= darkBound) continue;
          const chroma =
            Math.max(data[j], data[j + 1], data[j + 2]) -
            Math.min(data[j], data[j + 1], data[j + 2]);
          if (chroma > 28) continue;
          darkPixels += 1;
          if (ring.every(([dx, dy]) => luma(data, ((y + dy) * width + x + dx) * 4) >= cleanBound)) {
            isolated += 1;
          }
        }
      }
    }
  }

  const residualHist = new Uint32Array(1024);
  let residuals = 0;
  for (const win of flatWindows) {
    for (let y = Math.max(1, win.y); y < Math.min(height - 1, win.y + side); y += 1) {
      for (let x = Math.max(1, win.x); x < Math.min(width - 1, win.x + side); x += 1) {
        const i = (y * width + x) * 4;
        const v = luma(data, i);
        const l = luma(data, i - 4);
        const rr = luma(data, i + 4);
        const u = luma(data, i - width * 4);
        const dd = luma(data, i + width * 4);
        if (Math.max(v, l, rr, u, dd) - Math.min(v, l, rr, u, dd) > 24) continue;
        residualHist[Math.min(1023, Math.abs(4 * v - l - rr - u - dd))] += 1;
        residuals += 1;
      }
    }
  }
  // The 4-neighbour residual has 1.25x the pixel variance; MAD → sigma uses 1.4826.
  const noise = residuals
    ? (1.4826 * histogramPercentile(residualHist, residuals, 0.5)) / 4 / Math.sqrt(1.25)
    : 0;

  return {
    width,
    height,
    paperLevel,
    inkLevel,
    contrast,
    unevenness,
    paperTint: round(paperTint, 1),
    inkCoverage: round(samples ? dark / samples : 0, 4),
    strokeWidth,
    sharpness: round(sharpness),
    noise: round(noise),
    speckRatio: round(darkPixels ? isolated / darkPixels : 0, 4),
  };
}

export function measureDocumentImage(surface: CanvasSurface): DocumentImageStats {
  const { width, height } = surface;
  const pixels = getContext2d(surface, true).getImageData(0, 0, width, height).data;
  return measureDocumentPixels(pixels, width, height);
}

export interface ResolvedParams<T> {
  /** Parameters actually used. */
  params: T;
  /** Fields estimated from the image; every other field came from the caller or the fixed defaults. */
  autoFields: (keyof T)[];
  /** Measurements behind `autoFields`; null when nothing was estimated. */
  stats: DocumentImageStats | null;
}

/**
 * Caller-provided fields always win. Remaining fields are estimated from the image
 * unless `auto` is false or the field only affects a sub-step the caller disabled.
 */
export function resolveAutoParams<T extends object>(
  defaults: T,
  options: Partial<T> & { auto?: boolean },
  estimate: (stats: DocumentImageStats) => T,
  measure: () => DocumentImageStats,
  unused: readonly (keyof T)[] = [],
): ResolvedParams<T> {
  const keys = Object.keys(defaults) as (keyof T)[];
  const autoFields =
    options.auto === false
      ? []
      : keys.filter((key) => options[key] === undefined && !unused.includes(key));
  const stats = autoFields.length ? measure() : null;
  const estimated = stats ? estimate(stats) : defaults;
  const params = { ...defaults };
  for (const key of keys) {
    const given = options[key];
    params[key] = (
      given !== undefined ? given : autoFields.includes(key) ? estimated[key] : defaults[key]
    ) as T[keyof T];
  }
  return { params, autoFields, stats };
}
