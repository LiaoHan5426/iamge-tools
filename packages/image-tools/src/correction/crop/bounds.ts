import {
  createSurface,
  getContext2d,
  getImageDimensions,
  releaseSurface,
} from "../../core/surface.js";
import type { ImageSource } from "../../core/types.js";
import type { CropResult, RectBox } from "../types.js";
import {
  blankSheetBounds,
  contentBounds,
  darkFrameBounds,
  graySheetInsets,
  insetReceiptBounds,
  narrowRimBounds,
  scannerInsets,
  uniformRim,
  wideMarginBounds,
} from "./strategies.js";

export function cropBounds(out: ImageSource, padding: number): CropResult | false {
  const { width: srcWidth, height: srcHeight } = getImageDimensions(out);
  const k = Math.min(1, 1000 / Math.max(srcWidth, srcHeight));
  const w = Math.max(1, Math.round(srcWidth * k));
  const h = Math.max(1, Math.round(srcHeight * k));
  const c = createSurface(w, h);
  const ctx = getContext2d(c, true);
  ctx.drawImage(out, 0, 0, w, h);
  const a = ctx.getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h);
  for (let i = 0; i < g.length; i += 1) {
    g[i] = (a[i * 4] * 77 + a[i * 4 + 1] * 150 + a[i * 4 + 2] * 29) >> 8;
  }
  releaseSurface(c);

  if (w < 80 || h < 80) return false;

  const frame = darkFrameBounds(g, w, h, a);
  const receipt = insetReceiptBounds(g, a, w, h, padding);
  if (receipt) return { box: receipt, kind: "insetReceipt", width: w, height: h };
  if (frame) {
    return { box: frame.box, framePadding: frame.padding, kind: "frame", width: w, height: h };
  }

  const rims = narrowRimBounds(g, w, h, a);
  const rim = rims.intersection;
  const scanner = scannerInsets(g, w, h) || graySheetInsets(g, a, w, h) || uniformRim(g, w, h);

  const intersectScanner = (box: RectBox): RectBox => {
    if (!scanner) return box;
    const clipped: RectBox = [
      Math.max(box[0], scanner[0]),
      Math.max(box[1], scanner[1]),
      Math.min(box[2], scanner[2]),
      Math.min(box[3], scanner[3]),
    ];
    return clipped[2] - clipped[0] >= 8 && clipped[3] - clipped[1] >= 8 ? clipped : box;
  };

  const trimDarkEdge = (box: RectBox): RectBox => {
    const [bl, bt, br, bb] = box;
    const bw = br - bl;
    const bh = bb - bt;
    if (bw < 32 || bh < 32) return box;
    const maxStep = Math.min(48, Math.round(Math.min(bw, bh) * 0.08));

    const rowQuantile = (y: number, q: number): number => {
      const vals: number[] = [];
      const step = Math.max(1, Math.floor(bw / 64));
      for (let x = bl; x < br; x += step) vals.push(g[y * w + x]);
      vals.sort((a, b) => a - b);
      return vals[Math.min(vals.length - 1, Math.floor(vals.length * q))];
    };
    const colQuantile = (x: number, q: number): number => {
      const vals: number[] = [];
      const step = Math.max(1, Math.floor(bh / 64));
      for (let y = bt; y < bb; y += step) vals.push(g[y * w + x]);
      vals.sort((a, b) => a - b);
      return vals[Math.min(vals.length - 1, Math.floor(vals.length * q))];
    };

    let nl = bl;
    let nt = bt;
    let nr = br;
    let nb = bb;

    if (rowQuantile(nt, 0.5) < 110) {
      let y = nt;
      while (y < nt + maxStep && y < nb - 8 && rowQuantile(y, 0.04) < 145) y += 1;
      if (y > nt && y < nt + maxStep && rowQuantile(Math.min(nb - 1, y + 3), 0.5) >= 150) nt = y + 2;
    }
    if (rowQuantile(nb - 1, 0.5) < 110) {
      let y = nb - 1;
      while (y > nb - 1 - maxStep && y > nt + 8 && rowQuantile(y, 0.04) < 145) y -= 1;
      if (y < nb - 1 && y > nb - 1 - maxStep && rowQuantile(Math.max(nt, y - 3), 0.5) >= 150) nb = y - 1;
    }
    if (colQuantile(nl, 0.5) < 110) {
      let x = nl;
      while (x < nl + maxStep && x < nr - 8 && colQuantile(x, 0.04) < 145) x += 1;
      if (x > nl && x < nl + maxStep && colQuantile(Math.min(nr - 1, x + 3), 0.5) >= 150) nl = x + 2;
    }
    if (colQuantile(nr - 1, 0.5) < 110) {
      let x = nr - 1;
      while (x > nr - 1 - maxStep && x > nl + 8 && colQuantile(x, 0.04) < 145) x -= 1;
      if (x < nr - 1 && x > nr - 1 - maxStep && colQuantile(Math.max(nl, x - 3), 0.5) >= 150) nr = x - 1;
    }

    return nr - nl >= 8 && nb - nt >= 8 ? [nl, nt, nr, nb] : box;
  };

  const combineRim = (box: RectBox): RectBox => {
    const clipped = intersectScanner(box);
    if (!rim) return trimDarkEdge(clipped);
    return trimDarkEdge([
      Math.max(clipped[0], rim[0]),
      Math.max(clipped[1], rim[1]),
      Math.min(clipped[2], rim[2]),
      Math.min(clipped[3], rim[3]),
    ]);
  };

  const rimFallback = (): CropResult | false => {
    if (rims.fallback) {
      return { box: intersectScanner(rims.fallback), kind: "narrowRim", width: w, height: h };
    }
    return scanner ? { box: scanner, kind: "scanner", width: w, height: h } : false;
  };

  const sheet = blankSheetBounds(g, w, h, a);
  if (sheet) {
    return {
      box: combineRim(wideMarginBounds(g, a, w, h, padding, sheet) || sheet),
      kind: "blankSheet",
      width: w,
      height: h,
    };
  }

  const wide = wideMarginBounds(g, a, w, h, padding, [0, 0, w, h]);
  const q = contentBounds(g, w, h, padding);
  if (!q) {
    return wide ? { box: combineRim(wide), kind: "content", width: w, height: h } : rimFallback();
  }

  const saturation = (j: number): number =>
    Math.max(a[j], a[j + 1], a[j + 2]) - Math.min(a[j], a[j + 1], a[j + 2]);

  let l = q[0];
  let t = q[1];
  let r = q[2];
  let b = q[3];
  const pad = Math.max(4, Math.round(Math.min(w, h) * 0.018));
  const witnesses = new Uint8Array(w * h);

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      if (x >= q[0] && x < q[2] && y >= q[1] && y < q[3]) continue;
      const i = y * w + x;
      const j = i * 4;
      const v = g[i];
      const chroma = saturation(j);
      const horizontal = x >= 2 && x < w - 2 ? Math.min(g[i - 2], g[i + 2]) - v : 0;
      const vertical = y >= 2 && y < h - 2 ? Math.min(g[i - w * 2], g[i + w * 2]) - v : 0;
      const contrast = Math.max(horizontal, vertical);
      let nearbyChroma = chroma;
      if (x >= 2 && x < w - 2 && y >= 2 && y < h - 2) {
        nearbyChroma = Math.min(
          saturation(j - 8),
          saturation(j + 8),
          saturation(j - w * 8),
          saturation(j + w * 8),
        );
      }
      const redInk = a[j] - a[j + 1] >= 14 && a[j] - a[j + 2] >= 12;
      const colored = chroma >= 15 && (chroma - nearbyChroma >= 7 || contrast >= 4);
      if (v >= 225 && a[j + 2] > a[j] && !redInk && contrast < 18) continue;
      if (redInk && colored) witnesses[i] = 2;
      else if (colored || contrast >= 8) witnesses[i] = 1;
      else if ((x < 2 || x >= w - 2 || y < 2 || y >= h - 2) && v < 135 && contrast >= 10) {
        witnesses[i] = 1;
      }
    }
  }

  for (let y = 0; y < h; y += 1) {
    for (let x = 0; x < w; x += 1) {
      const weight = witnesses[y * w + x];
      if (!weight) continue;
      if (weight === 1) {
        const gap = Math.max(q[0] - x, x - q[2] + 1, q[1] - y, y - q[3] + 1);
        if (gap > pad) {
          let count = 0;
          for (let yy = Math.max(0, y - 2); yy <= Math.min(h - 1, y + 2); yy += 1) {
            for (let xx = Math.max(0, x - 2); xx <= Math.min(w - 1, x + 2); xx += 1) {
              if (witnesses[yy * w + xx]) count += 1;
            }
          }
          if (count < 4) continue;
        }
      }
      l = Math.min(l, x - pad);
      t = Math.min(t, y - pad);
      r = Math.max(r, x + pad + 1);
      b = Math.max(b, y + pad + 1);
    }
  }

  l = Math.max(0, l);
  t = Math.max(0, t);
  r = Math.min(w, r);
  b = Math.min(h, b);
  if (wide) {
    l = Math.max(l, wide[0]);
    t = Math.max(t, wide[1]);
    r = Math.min(r, wide[2]);
    b = Math.min(b, wide[3]);
  }
  if ((r - l) * (b - t) > w * h * 0.97 || r - l < 8 || b - t < 8) return rimFallback();
  return { box: combineRim([l, t, r, b]), kind: "content", width: w, height: h };
}
