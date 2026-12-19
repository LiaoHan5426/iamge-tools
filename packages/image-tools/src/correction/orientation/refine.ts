import {
  createSurface,
  getContext2d,
  getImageDimensions,
  releaseSurface,
} from "../../core/surface.js";
import type { ImageSource } from "../../core/types.js";
import { insetReceiptBounds } from "../crop/strategies.js";
import type { OrientationPrediction } from "../types.js";

export function directionAccepted(result: OrientationPrediction | null | undefined): boolean {
  return Boolean(
    result && result.confidence >= 0.6 && result.margin >= 0.3 && result.consistency >= 0.75,
  );
}

async function refineOnClearRegion(
  canvas: ImageSource,
  predictDirection: (surface: ImageSource) => Promise<OrientationPrediction>,
): Promise<OrientationPrediction> {
  const base = await predictDirection(canvas);
  if (directionAccepted(base)) return base;

  const { width: w, height: h } = getImageDimensions(canvas);
  const longSide = Math.max(w, h);
  const shortSide = Math.min(w, h);
  if (longSide < shortSide * 1.18) return base;

  const k = Math.min(1, 320 / longSide);
  const c = createSurface(Math.max(1, Math.round(w * k)), Math.max(1, Math.round(h * k)));
  const ctx = getContext2d(c, true);
  ctx.drawImage(canvas, 0, 0, c.width, c.height);
  const a = ctx.getImageData(0, 0, c.width, c.height).data;
  const W = c.width;
  const H = c.height;
  const g = new Uint8Array(W * H);
  for (let i = 0; i < g.length; i += 1) {
    g[i] = (a[i * 4] * 77 + a[i * 4 + 1] * 150 + a[i * 4 + 2] * 29) >> 8;
  }
  releaseSurface(c);

  const weight = [0, 0];
  const horizontal = w > h;
  for (let y = Math.max(3, Math.round(H * 0.06)); y < H * 0.94; y += 1) {
    for (let x = Math.max(3, Math.round(W * 0.06)); x < W * 0.94; x += 1) {
      if (x >= W - 3 || y >= H - 3) continue;
      const i = y * W + x;
      const along = horizontal ? x / W : y / H;
      if (along > 0.43 && along < 0.57) continue;
      const local =
        Math.max(Math.min(g[i - 2], g[i + 2]), Math.min(g[i - W * 2], g[i + W * 2])) - g[i];
      if (local >= 24 && g[i] < 198) weight[along < 0.5 ? 0 : 1] += Math.min(60, local);
    }
  }
  if (
    Math.max(weight[0], weight[1]) < 3000 ||
    Math.max(weight[0], weight[1]) < Math.min(weight[0], weight[1]) * 1.7
  ) {
    return base;
  }

  const center = weight[0] > weight[1] ? 0.25 : 0.75;
  const verifyScale = async (scale: number): Promise<OrientationPrediction | null> => {
    const size = Math.round(shortSide * scale);
    const left = horizontal ? w * center - size / 2 : (w - size) / 2;
    const top = horizontal ? (h - size) / 2 : h * center - size / 2;
    const tileSide = Math.min(384, size);
    const tile = createSurface(tileSide, tileSide);
    try {
      getContext2d(tile).drawImage(
        canvas,
        Math.max(0, Math.min(w - size, left)),
        Math.max(0, Math.min(h - size, top)),
        size,
        size,
        0,
        0,
        tileSide,
        tileSide,
      );
      const r = await predictDirection(tile);
      return directionAccepted(r) ? r : null;
    } catch {
      return null;
    } finally {
      releaseSurface(tile);
    }
  };

  const first = await verifyScale(0.78);
  if (!first) return base;
  const second = await verifyScale(0.67);
  if (!second || first.orientation !== second.orientation) return base;
  return { ...second, local: true };
}

export async function refineDirection(
  image: ImageSource,
  predict: (surface: ImageSource) => Promise<OrientationPrediction>,
  initial?: OrientationPrediction,
): Promise<OrientationPrediction> {
  let pendingInitial: OrientationPrediction | undefined = initial;
  const run = async (surface: ImageSource): Promise<OrientationPrediction> => {
    if (pendingInitial) {
      const first = pendingInitial;
      pendingInitial = undefined;
      return first;
    }
    return predict(surface);
  };

  const result = await refineOnClearRegion(image, run);
  if (directionAccepted(result)) return result;

  const { width: w, height: h } = getImageDimensions(image);
  const scale = Math.min(1, 1000 / Math.max(w, h));
  const sample = createSurface(
    Math.max(1, Math.round(w * scale)),
    Math.max(1, Math.round(h * scale)),
  );
  const ctx = getContext2d(sample, true);
  ctx.drawImage(image, 0, 0, sample.width, sample.height);
  const data = ctx.getImageData(0, 0, sample.width, sample.height).data;
  const g = new Uint8Array(sample.width * sample.height);
  for (let i = 0; i < g.length; i += 1) {
    g[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
  }
  const box = insetReceiptBounds(g, data, sample.width, sample.height, 0.025);
  if (!box) {
    releaseSurface(sample);
    return result;
  }

  const tile = createSurface(box[2] - box[0], box[3] - box[1]);
  getContext2d(tile).drawImage(
    sample,
    box[0],
    box[1],
    tile.width,
    tile.height,
    0,
    0,
    tile.width,
    tile.height,
  );
  releaseSurface(sample);

  try {
    const local = await run(tile);
    if (directionAccepted(local)) return { ...local, local: true };
    return result;
  } catch {
    return result;
  } finally {
    releaseSurface(tile);
  }
}
