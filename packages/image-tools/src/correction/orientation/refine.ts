import {
  createSurface,
  getContext2d,
  getImageDimensions,
  releaseSurface,
} from "../../core/surface.js";
import type { ImageSource } from "../../core/types.js";
import { insetReceiptBounds } from "../crop/strategies.js";
import type { DiagnosticReport } from "../diagnostics.js";
import type { OrientationPrediction } from "../types.js";

const TILE_SAMPLE_MAX = 768;
const TILE_SIDE_RATIO = 0.4;
const TILE_MIN_SIDE = 48;
const TILE_COUNT = 3;
const TILE_MIN_INK = 0.03;
const TILE_RESOLUTION = 384;

export function directionAccepted(result: OrientationPrediction | null | undefined): boolean {
  return Boolean(
    result && result.confidence >= 0.6 && result.margin >= 0.3 && result.consistency >= 0.75,
  );
}

/** The classifier saturates near 0.925, so only a full-page vote at that level skips tile checks. */
export function directionNearCertain(result: OrientationPrediction | null | undefined): boolean {
  return Boolean(
    result && result.confidence >= 0.9 && result.margin >= 0.8 && result.consistency >= 1,
  );
}

interface TextTile {
  x: number;
  y: number;
  side: number;
}

export interface TileVote extends TextTile {
  orientation: number;
  confidence: number;
  margin: number;
  accepted: boolean;
}

/**
 * The model only sees a 224px centre crop, which may be blank paper or a round stamp.
 * Pick the densest dark-stroke squares instead; red stamp pixels do not count as text.
 */
function selectTextTiles(image: ImageSource): TextTile[] {
  const { width: w, height: h } = getImageDimensions(image);
  const k = Math.min(1, TILE_SAMPLE_MAX / Math.max(w, h));
  const W = Math.max(1, Math.round(w * k));
  const H = Math.max(1, Math.round(h * k));
  const side = Math.round(Math.min(W, H) * TILE_SIDE_RATIO);
  if (side < TILE_MIN_SIDE) return [];

  const sample = createSurface(W, H);
  let data: Uint8ClampedArray;
  try {
    const ctx = getContext2d(sample, true);
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(image, 0, 0, W, H);
    data = ctx.getImageData(0, 0, W, H).data;
  } finally {
    releaseSurface(sample);
  }

  const g = new Uint8Array(W * H);
  for (let i = 0; i < g.length; i += 1) {
    g[i] = (data[i * 4] * 77 + data[i * 4 + 1] * 150 + data[i * 4 + 2] * 29) >> 8;
  }
  const stride = W + 1;
  const integral = new Float64Array(stride * (H + 1));
  for (let y = 0; y < H; y += 1) {
    let row = 0;
    for (let x = 0; x < W; x += 1) {
      const i = y * W + x;
      if (x >= 2 && y >= 2 && x < W - 2 && y < H - 2) {
        const local =
          Math.max(Math.min(g[i - 2], g[i + 2]), Math.min(g[i - W * 2], g[i + W * 2])) - g[i];
        const r = data[i * 4];
        const stamp = r - Math.max(data[i * 4 + 1], data[i * 4 + 2]) > 40;
        if (local >= 24 && g[i] < 198 && !stamp) row += 1;
      }
      integral[(y + 1) * stride + x + 1] = integral[y * stride + x + 1] + row;
    }
  }

  const step = Math.max(4, Math.round(side / 6));
  const area = side * side;
  const candidates: { x: number; y: number; ink: number }[] = [];
  for (let y = 0; y + side <= H; y += step) {
    for (let x = 0; x + side <= W; x += step) {
      const ink =
        (integral[(y + side) * stride + x + side] -
          integral[y * stride + x + side] -
          integral[(y + side) * stride + x] +
          integral[y * stride + x]) /
        area;
      if (ink >= TILE_MIN_INK) candidates.push({ x, y, ink });
    }
  }
  candidates.sort((a, b) => b.ink - a.ink);

  const picked: { x: number; y: number }[] = [];
  const minGap = side * 0.6;
  for (const c of candidates) {
    if (picked.length >= TILE_COUNT) break;
    if (picked.every((p) => Math.abs(p.x - c.x) >= minGap || Math.abs(p.y - c.y) >= minGap)) {
      picked.push(c);
    }
  }
  return picked.map((p) => ({ x: p.x / k, y: p.y / k, side: side / k }));
}

/** Vote across text tiles; null unless at least two tiles agree and none confidently dissents. */
export async function predictTextTiles(
  image: ImageSource,
  predictDirection: (surface: ImageSource) => Promise<OrientationPrediction>,
  votes?: TileVote[],
): Promise<OrientationPrediction | null> {
  const tiles = selectTextTiles(image);
  if (tiles.length < 2) return null;

  const decisive: OrientationPrediction[] = [];
  for (const tile of tiles) {
    const tileSide = Math.min(TILE_RESOLUTION, Math.round(tile.side));
    const surface = createSurface(tileSide, tileSide);
    try {
      const ctx = getContext2d(surface);
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.drawImage(image, tile.x, tile.y, tile.side, tile.side, 0, 0, tileSide, tileSide);
      const result = await predictDirection(surface);
      const accepted = directionAccepted(result);
      if (accepted) decisive.push(result);
      votes?.push({
        x: Math.round(tile.x),
        y: Math.round(tile.y),
        side: Math.round(tile.side),
        orientation: result.orientation,
        confidence: result.confidence,
        margin: result.margin,
        accepted,
      });
    } finally {
      releaseSurface(surface);
    }
  }
  if (decisive.length < 2) return null;
  const orientation = decisive[0].orientation;
  if (decisive.some((r) => r.orientation !== orientation)) return null;

  const mean = (pick: (r: OrientationPrediction) => number) =>
    decisive.reduce((sum, r) => sum + pick(r), 0) / decisive.length;
  return {
    orientation,
    confidence: mean((r) => r.confidence),
    margin: mean((r) => r.margin),
    consistency: mean((r) => r.consistency),
    local: true,
    tiles: decisive.length,
  };
}

/**
 * Full-page prediction first; when it is not saturated, text tiles get the final say.
 * Falls back to the clear-region and receipt refinements when the tiles cannot agree.
 */
export async function resolveDirection(
  image: ImageSource,
  predict: (surface: ImageSource) => Promise<OrientationPrediction>,
  initial?: OrientationPrediction,
  report?: DiagnosticReport,
): Promise<OrientationPrediction> {
  const base = initial || (await predict(image));
  const decide = (decision: string, result: OrientationPrediction, votes?: TileVote[]) => {
    report?.("方向复核", { decision, base, result, ...(votes ? { votes } : {}) });
    return result;
  };
  if (directionNearCertain(base)) return decide("整页结果已饱和", base);
  const votes: TileVote[] = [];
  const tiles = await predictTextTiles(image, predict, votes).catch(() => null);
  if (tiles) return decide("文字切块投票", tiles, votes);
  if (directionAccepted(base)) return decide("切块未达成一致，沿用整页结果", base, votes);
  return decide("兜底细化", await refineDirection(image, predict, base), votes);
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
