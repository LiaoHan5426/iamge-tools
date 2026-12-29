import type { FramePaddingRun, RectBox } from "../types.js";

export interface DarkFrameResult {
  box: RectBox;
  padding: FramePaddingRun[];
}

export interface NarrowRimResult {
  intersection: RectBox | null;
  fallback: RectBox | null;
}

/** Local dark-ink contrast, excluding peripheral paper edges and isolated marks. */
export function contentBounds(
  g: Uint8Array,
  w: number,
  h: number,
  padding: number,
): RectBox | null {
  const step = 12;
  const nx = Math.ceil(w / step);
  const ny = Math.ceil(h / step);
  const tiles = new Uint16Array(nx * ny);
  const active = new Uint8Array(nx * ny);
  const mx = Math.max(4, Math.round(w * 0.045));
  const my = Math.max(4, Math.round(h * 0.045));

  for (let y = my; y < h - my; y += 1) {
    for (let x = mx; x < w - mx; x += 1) {
      const i = y * w + x;
      const v = g[i];
      const contrast = Math.max(g[i - 4], g[i + 4], g[i - 4 * w], g[i + 4 * w]) - v;
      if (contrast >= 19 && v < 225) {
        tiles[Math.floor(y / step) * nx + Math.floor(x / step)] += 1;
      }
    }
  }

  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      const i = y * nx + x;
      if (tiles[i] < 5) continue;
      let neighbors = 0;
      for (let yy = Math.max(0, y - 1); yy <= Math.min(ny - 1, y + 1); yy += 1) {
        for (let xx = Math.max(0, x - 1); xx <= Math.min(nx - 1, x + 1); xx += 1) {
          if (tiles[yy * nx + xx] >= 5) neighbors += 1;
        }
      }
      if (neighbors >= 3) active[i] = 1;
    }
  }

  const rows = new Int32Array(ny);
  const cols = new Int32Array(nx);
  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      if (active[y * nx + x]) {
        rows[y] += 1;
        cols[x] += 1;
      }
    }
  }

  let l = nx;
  let r = -1;
  let t = ny;
  let b = -1;
  for (let y = 0; y < ny; y += 1) {
    if (rows[y] >= Math.max(3, Math.ceil(nx * 0.055))) {
      t = Math.min(t, y);
      b = y;
    }
  }
  for (let x = 0; x < nx; x += 1) {
    if (cols[x] >= Math.max(3, Math.ceil(ny * 0.035))) {
      l = Math.min(l, x);
      r = x;
    }
  }
  if (r - l < 3 || b - t < 2) return null;

  let L = l;
  let R = r;
  let T = t;
  let B = b;
  for (let y = Math.max(0, t - 3); y <= Math.min(ny - 1, b + 3); y += 1) {
    for (let x = Math.max(0, l - 3); x <= Math.min(nx - 1, r + 3); x += 1) {
      if (active[y * nx + x]) {
        L = Math.min(L, x);
        R = Math.max(R, x);
        T = Math.min(T, y);
        B = Math.max(B, y);
      }
    }
  }

  const pad = Math.max(8, Math.round(Math.min(w, h) * padding));
  return [
    Math.max(0, L * step - pad),
    Math.max(0, T * step - pad),
    Math.min(w, (R + 1) * step + pad),
    Math.min(h, (B + 1) * step + pad),
  ];
}

/** Find the paper-facing edge of a broad dark strip, even behind a white scanner margin. */
export function darkFrameBounds(
  g: Uint8Array,
  w: number,
  h: number,
  rgba: Uint8ClampedArray,
): DarkFrameResult | null {
  interface FrameHit {
    z: number;
    t: number;
    broad: boolean;
  }
  const sides: ({ cut: number; hits: FrameHit[] } | undefined)[] = [];
  const box: RectBox = [0, 0, w, h];
  let supported = 0;
  let broad = 0;

  for (let side = 0; side < 4; side += 1) {
    const vertical = side === 0 || side === 2;
    const reverse = side >= 2;
    const D = vertical ? w : h;
    const L = vertical ? h : w;
    const start = Math.round(L * 0.13);
    const end = Math.round(L * 0.87);
    const limit = Math.floor(D * 0.23);
    const step = Math.max(2, Math.round(L / 210));
    const band = Math.max(3, Math.round(D * 0.007));
    const look = Math.max(6, Math.round(D * 0.013));
    const prefix = new Uint16Array(limit + look + 4);
    const sum = new Uint32Array(prefix.length);
    const nearBlack = new Uint16Array(prefix.length);
    let hits: FrameHit[] = [];
    let samples = 0;

    for (let t = start; t < end; t += step) {
      samples += 1;
      for (let z = 0; z < prefix.length - 1; z += 1) {
        const n = reverse ? D - 1 - z : z;
        const v = vertical ? g[t * w + n] : g[n * w + t];
        sum[z + 1] = sum[z] + v;
        prefix[z + 1] = prefix[z] + (v < 92 ? 1 : 0);
        nearBlack[z + 1] = nearBlack[z] + (v < 40 ? 1 : 0);
      }
      for (let z = band; z <= limit; z += 1) {
        if (prefix[z] - prefix[z - band] < Math.ceil(band * 0.8)) continue;
        const inner = (sum[z + look] - sum[z]) / look;
        const outer = (sum[z] - sum[z - band]) / band;
        const edgePixel = sum[z + 1] - sum[z];
        const scannerEdge = inner >= 108 && inner - outer >= 48 && edgePixel >= 86;
        const photographedEdge =
          nearBlack[z] >= z * 0.86 &&
          sum[Math.min(4, z)] <= Math.min(4, z) * 30 &&
          inner >= 62 &&
          inner - outer >= 43 &&
          edgePixel >= Math.max(48, outer + 28);
        if (!scannerEdge && !photographedEdge) continue;
        const longBand = Math.max(band, Math.round(D * 0.016));
        const a = Math.max(0, z - longBand);
        hits.push({
          z,
          t,
          broad: z - a === longBand && prefix[z] - prefix[a] >= longBand * 0.87,
        });
        break;
      }
    }

    if (hits.length < samples * 0.44) continue;
    let sorted = hits.map((hit) => hit.z);
    sorted.sort((a, b) => a - b);
    const median = sorted[sorted.length >> 1];
    const tolerance = Math.max(5, D * 0.065);
    hits = hits.filter((hit) => Math.abs(hit.z - median) <= tolerance);
    if (hits.length < samples * 0.44 || hits[hits.length - 1].t - hits[0].t < L * 0.43) continue;
    sorted = hits.map((hit) => hit.z);
    sorted.sort((a, b) => a - b);
    const cut = sorted[Math.floor((sorted.length - 1) * 0.91)] + 1;
    if (cut < 3) continue;
    const strong = hits.filter((hit) => hit.broad).length >= hits.length * 0.53;
    if (strong) broad += 1;
    sides[side] = { cut, hits };
    supported += 1;
    box[side] = reverse ? D - cut : cut;
  }

  if (supported < 3 || broad < 2 || (box[2] - box[0]) * (box[3] - box[1]) < w * h * 0.48) {
    return null;
  }

  for (let side = 0; side < 4; side += 1) {
    const frame = sides[side];
    if (!frame) continue;
    const vertical = side === 0 || side === 2;
    const reverse = side >= 2;
    const D = vertical ? w : h;
    const lo = box[vertical ? 1 : 0];
    const hi = box[vertical ? 3 : 2];
    let neighbor = 0;
    const depths = frame.hits.map((hit) => hit.z);
    depths.sort((a, b) => a - b);
    const outerDepth = depths[Math.floor((depths.length - 1) * 0.12)];
    const inset = Math.min(
      Math.floor(D * 0.23),
      depths[Math.floor((depths.length - 1) * 0.98)] + 2,
    );
    let nearestInk = inset + 4;
    let foundInk = false;

    for (let t = Math.max(3, lo + 3); t < hi - 3; t += 1) {
      while (neighbor + 1 < frame.hits.length && frame.hits[neighbor + 1].t <= t) neighbor += 1;
      let hit = frame.hits[neighbor];
      if (
        neighbor + 1 < frame.hits.length &&
        Math.abs(frame.hits[neighbor + 1].t - t) < Math.abs(hit.t - t)
      ) {
        hit = frame.hits[neighbor + 1];
      }
      if (Math.abs(hit.t - t) > 8) continue;
      for (let z = hit.z + 3; z < Math.min(D - 3, inset + 5); z += 1) {
        const crossCoord = reverse ? D - 1 - z : z;
        const x = vertical ? crossCoord : t;
        const y = vertical ? t : crossCoord;
        if (x < 3 || x >= w - 3 || y < 3 || y >= h - 3) continue;
        const i = y * w + x;
        const v = g[i];
        const j = i * 4;
        const along = vertical ? w : 1;
        const across = vertical ? 1 : w;
        const contrastAlong = Math.min(g[i - along * 3], g[i + along * 3]) - v;
        const contrastAcross = Math.min(g[i - across * 3], g[i + across * 3]) - v;
        const red = rgba[j] - rgba[j + 1] >= 18 && rgba[j] - rgba[j + 2] >= 14;
        if (red || (contrastAlong >= 26 && contrastAcross >= 9)) {
          nearestInk = Math.min(nearestInk, z);
          foundInk = true;
        }
      }
    }
    const cut = foundInk
      ? Math.min(inset, Math.max(0, Math.min(outerDepth - 2, nearestInk - 4)))
      : inset;
    box[side] = reverse ? D - cut : cut;
  }

  for (let side = 0; side < 4; side += 1) {
    if (sides[side]) continue;
    const vertical = side === 0 || side === 2;
    const reverse = side >= 2;
    const D = vertical ? w : h;
    const lo = box[vertical ? 1 : 0];
    const hi = box[vertical ? 3 : 2];
    let z = 0;
    for (; z < D * 0.14; z += 1) {
      const n = reverse ? D - 1 - z : z;
      let dark = 0;
      for (let t = lo; t < hi; t += 1) {
        if ((vertical ? g[t * w + n] : g[n * w + t]) < 240) dark += 1;
      }
      if (dark > Math.max(1, (hi - lo) * 0.009)) break;
    }
    if (z >= 9) box[side] = reverse ? D - z + 3 : z - 3;
  }

  const padding: FramePaddingRun[] = [];
  for (let side = 0; side < 4; side += 1) {
    const frameSide = sides[side];
    if (!frameSide) continue;
    const verticalSide = side === 0 || side === 2;
    const reverseSide = side >= 2;
    const depth = verticalSide ? w : h;
    const length = verticalSide ? h : w;
    const cropDepth = reverseSide ? depth - box[side] : box[side];
    const from = box[verticalSide ? 1 : 0];
    const to = box[verticalSide ? 3 : 2];
    let cursor = 0;

    const indexAt = (insetVal: number, alongVal: number): number => {
      const crossCoord = reverseSide ? depth - 1 - insetVal : insetVal;
      return verticalSide ? alongVal * w + crossCoord : crossCoord * w + alongVal;
    };

    const measureExterior = (line: number): number => {
      if (cropDepth < 3 || line < 0 || line >= length) return -1;
      let before = 0;
      for (let d = 1; d <= 3; d += 1) {
        if (g[indexAt(cropDepth - d, line)] < 96) before += 1;
      }
      if (before < 3) return -1;
      let z = cropDepth;
      const limitVal = Math.min(depth - 5, cropDepth + Math.ceil(depth * 0.035));
      const threshold = g[indexAt(cropDepth - 1, line)] < 35 ? 62 : 108;
      while (z < limitVal && g[indexAt(z, line)] < threshold) z += 1;
      if (z === cropDepth || z === limitVal) return -1;
      let light = 0;
      for (let d = 0; d < 5; d += 1) {
        if (g[indexAt(z + d, line)] >= threshold) light += 1;
      }
      return light >= 4 ? z : -1;
    };

    const hits = frameSide.hits;
    for (let line = from; line < to; line += 1) {
      while (cursor + 1 < hits.length && hits[cursor + 1].t <= line) cursor += 1;
      let first = hits[cursor];
      let second = hits[cursor + 1];
      let predicted = measureExterior(line);
      if (predicted >= 0) {
        const previous = measureExterior(line - 2);
        const next = measureExterior(line + 2);
        if (
          previous < 0 ||
          next < 0 ||
          Math.abs(previous - predicted) > 3 ||
          Math.abs(next - predicted) > 3
        ) {
          predicted = -1;
        }
      }
      if (predicted < 0) {
        if (second && first.t <= line && second.t >= line && second.t - first.t <= 12) {
          predicted = first.z + ((second.z - first.z) * (line - first.t)) / (second.t - first.t);
        } else if (line < hits[0].t || line > hits[hits.length - 1].t) {
          const endpoint = line < hits[0].t ? 0 : hits.length - 1;
          const neighborIdx =
            line < hits[0].t ? Math.min(15, hits.length - 1) : Math.max(0, hits.length - 16);
          first = hits[endpoint];
          second = hits[neighborIdx];
          if (Math.abs(line - first.t) > length * 0.16 || first.t === second.t) continue;
          const slope = Math.max(
            -0.18,
            Math.min(0.18, (second.z - first.z) / (second.t - first.t)),
          );
          predicted = first.z + slope * (line - first.t);
        } else {
          continue;
        }
      }
      const boundary = Math.min(depth - 1, Math.max(0, Math.floor(predicted) + 2));
      if (boundary <= cropDepth) continue;
      let stop = cropDepth;
      while (stop < boundary && g[indexAt(stop, line)] < 96) stop += 1;
      if (stop <= cropDepth) continue;
      let transition = stop;
      while (transition < Math.min(depth - 5, boundary + 4) && g[indexAt(transition, line)] < 108) {
        transition += 1;
      }
      if (Math.abs(transition - predicted) > 6 || transition >= depth - 5) continue;
      let light = 0;
      for (let look = 0; look < 5; look += 1) {
        if (g[indexAt(transition + look, line)] >= 108) light += 1;
      }
      if (light < 4) continue;
      stop = Math.min(stop, Math.max(cropDepth, transition - 1));
      if (stop <= cropDepth) continue;

      const samples: number[] = [];
      for (let dt = -4; dt <= 4; dt += 2) {
        for (let dz = 3; dz <= 11; dz += 4) {
          const t = line + dt;
          const z = transition + dz;
          if (t < 0 || t >= length || z >= depth) continue;
          const i = indexAt(z, t);
          if (g[i] >= 108) samples.push(i);
        }
      }
      if (samples.length < 7) continue;
      samples.sort((a, b) => g[a] - g[b]);
      const j = samples[samples.length >> 1] * 4;
      const color = `rgb(${rgba[j]},${rgba[j + 1]},${rgba[j + 2]})`;
      const near = reverseSide ? depth - stop : cropDepth;
      padding.push(
        verticalSide
          ? [near, line, stop - cropDepth, 1, color, true, reverseSide]
          : [line, near, 1, stop - cropDepth, color, false, reverseSide],
      );
    }
  }
  return { box, padding };
}

/** A large empty slab is removable only with a coherent paper seam and print on the other side. */
export function blankSheetBounds(
  g: Uint8Array,
  w: number,
  h: number,
  rgba: Uint8ClampedArray,
): RectBox | null {
  let best: { box: RectBox; score: number } | null = null;
  for (let axis = 0; axis < 2; axis += 1) {
    const at = (t: number, z: number): number => (axis ? g[z * w + t] : g[t * w + z]);
    const L = axis ? w : h;
    const D = axis ? h : w;
    const stride = Math.max(3, Math.round(D / 115));
    const x0 = Math.round(D * 0.1);
    const x1 = Math.round(D * 0.9);
    const step = Math.max(1, Math.round(L / 490));
    const offset = Math.max(4, Math.round(L * 0.007));
    let seam: { y: number; slope: number; score: number } | null = null;

    for (let slope = -0.072; slope < 0.073; slope += 0.012) {
      for (let y = Math.round(L * 0.25); y < L * 0.75; y += step) {
        let strong = 0;
        let wide = 0;
        let n = 0;
        for (let x = x0; x < x1; x += stride) {
          const t = Math.round(y + slope * (x - D / 2));
          const v = at(t, x);
          const surround = Math.max(at(t - offset, x), at(t + offset, x));
          if (v >= 65 && surround - v >= 14) {
            strong += 1;
            if (surround - Math.max(at(t - 1, x), at(t + 1, x)) >= 8) wide += 1;
          }
          n += 1;
        }
        const score = strong / n;
        if (score >= 0.61 && wide / n >= 0.39 && (!seam || score > seam.score)) {
          seam = { y, slope, score };
        }
      }
    }
    if (!seam) continue;

    const swing = (Math.abs(seam.slope) * D) / 2;
    const buffer = Math.max(8, Math.round(L * 0.014));
    const low = Math.floor(seam.y - swing - buffer);
    const high = Math.ceil(seam.y + swing + buffer);
    const counts = [0, 0];
    const pixels = [0, 0];
    const red = [0, 0];
    const tiles: [Record<string, number>, Record<string, number>] = [{}, {}];
    const peak = [0, 0];
    const tile = Math.max(9, Math.round(D * 0.025));
    const margin = Math.max(4, Math.round(D * 0.036));

    for (let t = 4; t < L - 4; t += 1) {
      if (t >= low && t <= high) continue;
      const side = t < low ? 0 : 1;
      for (let z = margin; z < D - margin; z += 1) {
        const v = at(t, z);
        const around = Math.max(
          Math.min(at(t - 3, z), at(t + 3, z)),
          Math.min(at(t, z - 3), at(t, z + 3)),
        );
        pixels[side] += 1;
        const i = (axis ? z * w + t : t * w + z) * 4;
        if (rgba[i] - rgba[i + 1] > 18 && rgba[i] - rgba[i + 2] > 12) red[side] += 1;
        if (v < 45 || around - v < 9) continue;
        counts[side] += 1;
        const key = `${Math.floor(t / tile)}/${Math.floor(z / tile)}`;
        const amount = (tiles[side][key] || 0) + 1;
        tiles[side][key] = amount;
        if (z > D * 0.09 && z < D * 0.91 && t > L * 0.027 && t < L * 0.973) {
          peak[side] = Math.max(peak[side], amount);
        }
      }
    }

    const d0 = counts[0] / Math.max(1, pixels[0]);
    const d1 = counts[1] / Math.max(1, pixels[1]);
    const empty = d0 < d1 ? 0 : 1;
    const density = Math.min(d0, d1);
    const printed = Math.max(d0, d1);
    if (
      red[empty] > 12 ||
      density > 0.0028 ||
      printed < 0.012 ||
      printed < density * 12 ||
      peak[empty] > tile * tile * 0.075
    ) {
      continue;
    }
    const box: RectBox = [0, 0, w, h];
    box[empty ? (axis ? 2 : 3) : axis ? 0 : 1] = empty ? high : low;
    if (!best || seam.score > best.score) best = { box, score: seam.score };
  }
  return best ? best.box : null;
}

export function wideMarginBounds(
  g: Uint8Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  padding: number,
  initial: RectBox,
): RectBox | null {
  const box: RectBox = [initial[0], initial[1], initial[2], initial[3]];
  let changed = false;
  const bins = 40;
  const inset = Math.max(8, Math.round(Math.min(w, h) * padding));

  for (let axis = 0; axis < 2; axis += 1) {
    const length = axis ? w : h;
    const depth = axis ? h : w;
    const start = initial[axis ? 0 : 1];
    const end = initial[axis ? 2 : 3];
    const acrossStart = initial[axis ? 1 : 0];
    const acrossEnd = initial[axis ? 3 : 2];
    const extent = end - start;
    const breadth = acrossEnd - acrossStart;
    if (extent < 110 || breadth < 100) continue;

    const ink = new Uint32Array(bins);
    const middle = new Uint32Array(bins);
    const red = new Uint32Array(bins);
    const samples = new Uint32Array(bins);
    const midSamples = new Uint32Array(bins);
    const tilesAcross = Math.ceil(breadth / 16);
    const compact = new Uint16Array(bins * tilesAcross);
    const alongSide = new Uint32Array(bins);
    const crossSide = new Uint32Array(bins);
    const darkSide = new Uint32Array(bins);
    const edge = Math.max(4, Math.round(breadth * 0.035));
    const mid = Math.round(breadth * 0.22);

    for (let t = Math.max(start + 4, 4); t < Math.min(end - 4, length - 4); t += 1) {
      const bin = Math.min(bins - 1, Math.floor(((t - start) * bins) / extent));
      for (let z = Math.max(acrossStart + 4, 4); z < Math.min(acrossEnd - 4, depth - 4); z += 1) {
        const index = axis ? z * w + t : t * w + z;
        const color = index * 4;
        const value = g[index];
        if (rgba[color] - rgba[color + 1] >= 18 && rgba[color] - rgba[color + 2] >= 14) {
          red[bin] += 1;
        }
        const alongStep = axis ? 4 : 4 * w;
        const crossStep = axis ? 4 * w : 4;
        const along = Math.min(g[index - alongStep], g[index + alongStep]) - value;
        const cross = Math.min(g[index - crossStep], g[index + crossStep]) - value;
        const stroke = along >= 12 && (cross >= 5 || along >= 22);
        if (Math.min(along, cross) >= 8 && (Math.max(along, cross) >= 20 || value <= 150)) {
          compact[bin * tilesAcross + Math.floor((z - acrossStart) / 16)] += 1;
        }
        const center = z >= acrossStart + mid && z < acrossEnd - mid;
        if (center) {
          midSamples[bin] += 1;
          if (stroke) middle[bin] += 1;
        }
        if (z < acrossStart + edge || z >= acrossEnd - edge) continue;
        samples[bin] += 1;
        if (stroke) ink[bin] += 1;
        if (!center) {
          if (along >= 12) alongSide[bin] += 1;
          if (cross >= 12) crossSide[bin] += 1;
          if (value < 170) darkSide[bin] += 1;
        }
      }
    }

    let peak = 0;
    for (let b = 0; b < bins; b += 1) {
      peak = Math.max(peak, ink[b] / Math.max(1, samples[b]));
    }
    if (peak < 0.014) continue;

    const findBoundary = (reversed: boolean): number => {
      let empty = 0;
      for (let j = 0; j < bins * 0.68; j += 1) {
        const band = reversed ? bins - 1 - j : j;
        if (red[band] >= 14) break;
        const n = Math.max(1, samples[band]);
        const clearMiddle = middle[band] < Math.max(3, midSamples[band] * 0.0014);
        let concentrated = false;
        for (let tile = 0; tile < tilesAcross; tile += 1) {
          if (compact[band * tilesAcross + tile] >= 10) {
            concentrated = true;
            break;
          }
        }
        const quiet = !concentrated && ink[band] < Math.max(4, n * 0.0024) && clearMiddle;
        const outerRim = j < 2 && !concentrated && (reversed ? end === length : start === 0);
        const streaks =
          clearMiddle &&
          crossSide[band] > Math.max(12, alongSide[band] * 1.65) &&
          darkSide[band] < n * 0.008;
        if (!quiet && !streaks && !outerRim) break;
        empty += 1;
      }
      return empty;
    };

    const near = findBoundary(false);
    const far = findBoundary(true);
    const nearTrim = Math.max(0, Math.floor((near * extent) / bins) - inset);
    const farTrim = Math.max(0, Math.floor((far * extent) / bins) - inset);
    if (near + far >= bins - 4) continue;
    if (nearTrim >= extent * 0.145) {
      box[axis ? 0 : 1] += nearTrim;
      changed = true;
    }
    if (farTrim >= extent * 0.145) {
      box[axis ? 2 : 3] -= farTrim;
      changed = true;
    }
  }
  return changed ? box : null;
}

/** A small warm-toned receipt on neutral backing needs its own paper region. */
export function insetReceiptBounds(
  g: Uint8Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
  padding: number,
): RectBox | null {
  const step = 12;
  const nx = Math.ceil(w / step);
  const ny = Math.ceil(h / step);
  const mask = new Uint8Array(nx * ny);
  const queue = new Int32Array(nx * ny);

  for (let y = 0; y < ny; y += 1) {
    for (let x = 0; x < nx; x += 1) {
      let warm = 0;
      let n = 0;
      for (let yy = y * step; yy < Math.min(h, (y + 1) * step); yy += 1) {
        for (let xx = x * step; xx < Math.min(w, (x + 1) * step); xx += 1) {
          const i = yy * w + xx;
          const j = i * 4;
          n += 1;
          if (g[i] > 90 && rgba[j] - rgba[j + 2] >= 10 && rgba[j] - rgba[j + 1] >= 2) warm += 1;
        }
      }
      if (warm >= n * 0.5) mask[y * nx + x] = 1;
    }
  }

  let best: { box: RectBox; count: number } | null = null;
  for (let i = 0; i < mask.length; i += 1) {
    if (mask[i] !== 1) continue;
    let head = 0;
    let tail = 1;
    let l = nx;
    let r = 0;
    let t = ny;
    let b = 0;
    queue[0] = i;
    mask[i] = 2;
    while (head < tail) {
      const k = queue[head];
      head += 1;
      const x = k % nx;
      const y = Math.floor(k / nx);
      if (x < l) l = x;
      if (x > r) r = x;
      if (y < t) t = y;
      if (y > b) b = y;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const u = x + dx;
          const v = y + dy;
          if (u < 0 || v < 0 || u >= nx || v >= ny) continue;
          const q = v * nx + u;
          if (mask[q] !== 1) continue;
          mask[q] = 2;
          queue[tail] = q;
          tail += 1;
        }
      }
    }
    const areaVal = (r - l + 1) * (b - t + 1);
    if (
      areaVal < nx * ny * 0.055 ||
      areaVal > nx * ny * 0.48 ||
      tail < areaVal * 0.53 ||
      r - l < 5 ||
      b - t < 5
    ) {
      continue;
    }
    if (!best || tail > best.count) {
      best = {
        box: [l * step, t * step, Math.min(w, (r + 1) * step), Math.min(h, (b + 1) * step)],
        count: tail,
      };
    }
  }
  if (!best) return null;

  const margin = Math.max(step * 2, Math.round(Math.min(w, h) * padding));
  const box: RectBox = [
    Math.max(0, best.box[0] - margin),
    Math.max(0, best.box[1] - margin),
    Math.min(w, best.box[2] + margin),
    Math.min(h, best.box[3] + margin),
  ];

  let red = 0;
  let ink = 0;
  const external = new Uint16Array(nx * ny);
  for (let y = 4; y < h - 4; y += 1) {
    for (let x = 4; x < w - 4; x += 1) {
      const i = y * w + x;
      const j = i * 4;
      const v = g[i];
      const a = Math.min(g[i - 3], g[i + 3]) - v;
      const b = Math.min(g[i - 3 * w], g[i + 3 * w]) - v;
      const colored = rgba[j] - rgba[j + 1] >= 22 && rgba[j] - rgba[j + 2] >= 18;
      if (x >= box[0] && x < box[2] && y >= box[1] && y < box[3]) {
        if (colored) red += 1;
        if (Math.min(a, b) >= 8 && Math.max(a, b) >= 20) ink += 1;
      } else if (colored || (Math.min(a, b) >= 9 && Math.max(a, b) >= 24)) {
        const tile = Math.floor(y / step) * nx + Math.floor(x / step);
        external[tile] += 1;
      }
    }
  }
  if (red < 60 || ink < 70) return null;

  let outside = 0;
  for (let y = 1; y < ny - 1; y += 1) {
    for (let x = 1; x < nx - 1; x += 1) {
      const i = y * nx + x;
      if (external[i] < 7) continue;
      let neighbors = 0;
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          if (external[i + dy * nx + dx] >= 7) neighbors += 1;
        }
      }
      if (neighbors >= 3) outside += 1;
    }
  }
  return outside <= 2 ? box : null;
}

/** Trim a narrow mixed white/black geometric rim when a gray paper interior is visible. */
export function narrowRimBounds(
  g: Uint8Array,
  w: number,
  h: number,
  rgba: Uint8ClampedArray,
): NarrowRimResult {
  const box: RectBox = [0, 0, w, h];
  const fallback: RectBox = [0, 0, w, h];
  let changed = false;
  let blackEvidence = false;
  let fallbackEvidence = false;

  for (let side = 0; side < 4; side += 1) {
    const vertical = side === 0 || side === 2;
    const reverse = side >= 2;
    const D = vertical ? w : h;
    const L = vertical ? h : w;
    const limit = Math.max(5, Math.floor(D * 0.065));
    const depths: number[] = [];
    const trace = new Int32Array(L);
    let dark = 0;
    let white = 0;
    for (let t = 0; t < L; t += 1) trace[t] = -1;

    for (let t = Math.floor(L * 0.05); t < L * 0.95; t += 2) {
      let z = 0;
      let black = false;
      let bright = false;
      for (; z < limit; z += 1) {
        const n = reverse ? D - 1 - z : z;
        const v = vertical ? g[t * w + n] : g[n * w + t];
        if (v < 60) black = true;
        if (v >= 247) bright = true;
        if (v >= 65 && v <= 235) {
          let run = 0;
          for (let k = 0; k < 5; k += 1) {
            const m = reverse ? D - 1 - z - k : z + k;
            const p = vertical ? g[t * w + m] : g[m * w + t];
            if (p >= 65 && p <= 235) run += 1;
          }
          if (run >= 4) break;
        }
      }
      if (z < limit) {
        depths.push(z);
        trace[t] = z;
        if (black) dark += 1;
        if (bright) white += 1;
      }
    }

    if (depths.length < L * 0.38 || (dark < L * 0.075 && white < L * 0.12)) continue;
    depths.sort((a, b) => a - b);
    const cut = depths[Math.floor((depths.length - 1) * 0.99)] + 1;
    if (cut < 3 || cut >= limit) continue;

    let priorStrokes = 0;
    for (let t = 4; t < L - 4; t += 1) {
      for (let z = 3; z < cut; z += 1) {
        const n = reverse ? D - 1 - z : z;
        const x = vertical ? n : t;
        const y = vertical ? t : n;
        if (x < 3 || x >= w - 3 || y < 3 || y >= h - 3) continue;
        const i = y * w + x;
        const v = g[i];
        if (v >= 60 && Math.min(g[i - 3], g[i + 3], g[i - 3 * w], g[i + 3 * w]) - v >= 16) {
          priorStrokes += 1;
        }
      }
    }
    if (priorStrokes <= Math.max(8, L * 0.025)) {
      fallback[side] = reverse ? D - cut : cut;
      if (dark >= L * 0.075) fallbackEvidence = true;
    }

    let strokes = 0;
    const inkTiles = new Uint16Array(Math.ceil(L / 12));
    let coloredInk = false;
    let compactInk = false;
    for (let t = 4; t < L - 4; t += 1) {
      let edge = trace[t];
      if (edge < 0 && t > 0 && trace[t - 1] >= 0) edge = trace[t - 1];
      if (edge < 0 && t + 1 < L && trace[t + 1] >= 0) edge = trace[t + 1];
      if (edge < 0) continue;
      for (let z = Math.max(3, edge + 2); z < cut; z += 1) {
        const n = reverse ? D - 1 - z : z;
        const x = vertical ? n : t;
        const y = vertical ? t : n;
        if (x < 3 || x >= w - 3 || y < 3 || y >= h - 3) continue;
        const i = y * w + x;
        const v = g[i];
        const j = i * 4;
        const along = Math.min(g[i - (vertical ? w : 1) * 3], g[i + (vertical ? w : 1) * 3]) - v;
        const across = Math.min(g[i - (vertical ? 1 : w) * 3], g[i + (vertical ? 1 : w) * 3]) - v;
        if (rgba[j] - rgba[j + 1] >= 18 && rgba[j] - rgba[j + 2] >= 14) coloredInk = true;
        if (along >= 16 && across >= 8) {
          strokes += 1;
          const tileIndex = Math.floor(t / 12);
          inkTiles[tileIndex] += 1;
          if (inkTiles[tileIndex] >= 5) compactInk = true;
        }
      }
    }

    if (
      priorStrokes > Math.max(8, L * 0.025) ||
      coloredInk ||
      strokes > Math.max(8, L * 0.025) ||
      compactInk
    ) {
      continue;
    }
    box[side] = reverse ? D - cut : cut;
    changed = true;
    if (dark >= L * 0.075) blackEvidence = true;
  }

  return {
    intersection: changed && blackEvidence ? box : null,
    fallback: fallbackEvidence ? fallback : null,
  };
}

/** A scanner strip can occur on just one side, behind a white rotation wedge. */
export function scannerInsets(g: Uint8Array, w: number, h: number): RectBox | null {
  const box: RectBox = [0, 0, w, h];
  let changed = false;

  for (let side = 0; side < 4; side += 1) {
    const vertical = side % 2 === 0;
    const reverse = side >= 2;
    const length = vertical ? h : w;
    const depth = vertical ? w : h;
    const limit = Math.floor(depth * 0.22);
    const ends: number[] = [];
    const widths: number[] = [];
    let first = length;
    let last = 0;
    const trace = new Uint16Array(length);

    for (let t = 0; t < length; t += 1) {
      let origin = vertical ? t * w : t;
      let stride = vertical ? 1 : w;
      if (reverse) {
        origin += (depth - 1) * stride;
        stride = -stride;
      }
      let z = 0;
      while (z < limit && g[origin + z * stride] >= 240) z += 1;
      if (z > depth * 0.09) continue;
      if (g[origin + z * stride] > 65) z += 1;
      const start = z;
      while (z < limit && g[origin + z * stride] < 65) z += 1;
      if (z - start < 3 || z >= limit) continue;
      let paper = 0;
      for (let k = 1; k <= 6; k += 1) {
        if (g[origin + (z + k) * stride] > 130) paper += 1;
      }
      if (paper < 5) continue;
      trace[t] = z;
      ends.push(z);
      widths.push(z - start);
      if (t < first) first = t;
      last = t;
    }

    if (ends.length < length * 0.72 || last - first < length * 0.85) continue;
    ends.sort((a, b) => a - b);
    widths.sort((a, b) => a - b);
    let cut = ends[Math.floor(ends.length * 0.99)] + 1;
    if (widths[widths.length >> 1] < Math.max(5, depth * 0.011) || cut >= limit) continue;

    let safe = cut;
    for (let t = 0; t < length; t += 1) {
      let origin = vertical ? t * w : t;
      let stride = vertical ? 1 : w;
      if (reverse) {
        origin += (depth - 1) * stride;
        stride = -stride;
      }
      let z = trace[t];
      if (!z) {
        let run = 0;
        let transition = 0;
        for (let pos = 0; pos < cut; pos += 1) {
          const value = g[origin + pos * stride];
          if (value < 80) {
            run += 1;
          } else if (run >= 3) {
            z = pos;
            break;
          } else if (run || (value < 220 && ++transition > 3)) {
            run = 0;
            break;
          }
        }
        if (!z && run >= 3) z = cut;
      }
      for (let pos = z ? z + 4 : 0; pos < safe; pos += 1) {
        const v = g[origin + pos * stride];
        const vNext = pos + 1 < depth ? g[origin + (pos + 1) * stride] : v;
        if ((v < 105 && vNext < 125) || (v < 130 && v + 40 < g[origin + (pos + 2) * stride])) {
          safe = Math.max(0, pos - 3);
          break;
        }
      }
    }
    cut = safe;
    if (cut < 3) continue;
    box[side] = reverse ? depth - cut : cut;
    changed = true;
  }
  return changed ? box : null;
}

/** Trace a gray sheet inside an outer white scanner margin or dark scanner strip. */
export function graySheetInsets(
  g: Uint8Array,
  rgba: Uint8ClampedArray,
  w: number,
  h: number,
): RectBox | null {
  const box: RectBox = [0, 0, w, h];
  let supported = 0;
  let darkLines = 0;
  let brightLines = 0;
  let grayCount = 0;
  const interior: number[] = [];

  for (let y = Math.floor(h * 0.2); y < h * 0.8; y += 5) {
    for (let x = Math.floor(w * 0.2); x < w * 0.8; x += 5) {
      const gray = g[y * w + x];
      interior.push(gray);
      if (gray >= 75 && gray <= 212) grayCount += 1;
    }
  }
  if (!interior.length || grayCount < interior.length * 0.6) return null;
  interior.sort((a, b) => a - b);
  const paperMed = interior[interior.length >> 1];
  const paperHigh = interior[Math.floor(interior.length * 0.8)];
  if (paperHigh > 205 || paperMed < 75) return null;

  const paperUpper = Math.min(212, paperHigh + 24);
  const paperLower = Math.max(65, paperMed - 65);
  const brightMarginThreshold = Math.min(242, Math.max(paperUpper + 16, paperHigh + 28));

  const order = [1, 3, 0, 2];
  for (let sideIndex = 0; sideIndex < 4; sideIndex += 1) {
    const side = order[sideIndex];
    const vertical = side % 2 === 0;
    const reverse = side >= 2;
    const length = vertical ? h : w;
    const depth = vertical ? w : h;
    const limit = Math.floor(depth * 0.26);
    const trace = new Uint16Array(length);
    const ends: number[] = [];
    let dark = 0;
    let bright = 0;
    const stride = (vertical ? 1 : w) * (reverse ? -1 : 1);

    for (let t = 0; t < length; t += 1) {
      const origin = (vertical ? t * w : t) + (reverse ? (depth - 1) * (vertical ? 1 : w) : 0);
      let z = 0;
      let black = 0;
      let outerBright = 0;
      for (; z < limit; z += 1) {
        const value = g[origin + z * stride];
        if (value < 60) black += 1;
        if (value >= brightMarginThreshold) outerBright += 1;
        if (value < paperLower || value > paperUpper) continue;
        let stable = 0;
        for (let k = 1; k <= 8; k += 1) {
          if (z + k >= depth) break;
          const next = g[origin + (z + k) * stride];
          if (next >= paperLower && next <= paperUpper + 6 && Math.abs(next - value) < 38) {
            stable += 1;
          }
        }
        if (stable >= 6) break;
      }
      if (z === limit) continue;
      trace[t] = z + 1;
      if (t < length * 0.035 || t > length * 0.965) continue;
      ends.push(z);
      if (black >= 2) dark += 1;
      if (outerBright >= 3 && z >= 4) bright += 1;
    }

    if (ends.length < length * 0.7) continue;
    ends.sort((a, b) => a - b);
    const qIndex =
      dark > length * 0.08 ? Math.floor(ends.length * 0.985) : Math.floor(ends.length * 0.94);
    let inset = ends[qIndex] + (dark > length * 0.08 ? 3 : 2);
    if (inset < 4 || inset >= limit) continue;

    for (let t = 2; t < length - 2; t += 1) {
      if (!trace[t] || (vertical && (t < box[1] || t >= box[3]))) continue;
      const origin = (vertical ? t * w : t) + (reverse ? (depth - 1) * (vertical ? 1 : w) : 0);
      for (let z = trace[t] + 1; z < inset; z += 1) {
        const i = origin + z * stride;
        const j = i * 4;
        const v = g[i];
        const along = vertical ? w : 1;
        const contrast = Math.min(g[i - 2 * along], g[i + 2 * along]) - v;
        const colored = rgba[j] - rgba[j + 1] > 22 && rgba[j] - rgba[j + 2] > 15;
        const stroke = contrast > 40 && g[i + 2 * stride] - v > 18;
        const across = Math.min(g[i - stride * 2], g[i + stride * 2]) - v;
        const adjacent = Math.min(g[i - along], g[i + along]) < 80;
        const onPaper =
          z >= 6 &&
          g[i - 2 * stride] <= paperUpper &&
          g[i - 4 * stride] <= paperUpper &&
          g[i - 6 * stride] <= paperUpper;
        if (
          colored ||
          (t >= length * 0.035 &&
            t <= length * 0.965 &&
            (stroke || (z > trace[t] + 5 && v < 60 && across > 45 && adjacent && onPaper)))
        ) {
          inset = Math.max(0, z - 8);
          break;
        }
      }
    }

    if (inset < 4) continue;
    box[side] = reverse ? depth - inset : inset;
    supported += 1;
    darkLines += dark / length;
    brightLines += bright / length;
  }
  return supported >= 2 && (darkLines > 0.08 || brightLines > 0.45) ? box : null;
}

/** A continuous black rim against uneven illumination is safer to remove in one cut. */
export function uniformRim(g: Uint8Array, w: number, h: number): RectBox | null {
  const box: RectBox = [0, 0, w, h];
  let changed = false;

  for (let side = 0; side < 4; side += 1) {
    const vertical = side % 2 === 0;
    const reverse = side >= 2;
    const length = vertical ? h : w;
    const depth = vertical ? w : h;
    const limit = Math.floor(depth * 0.026);
    const widths: number[] = [];
    const stride = (vertical ? 1 : w) * (reverse ? -1 : 1);

    for (let t = 0; t < length; t += 1) {
      const origin = (vertical ? t * w : t) + (reverse ? (depth - 1) * (vertical ? 1 : w) : 0);
      let z = 0;
      while (z < limit && g[origin + stride * z] < 45) z += 1;
      if (z >= 2 && z < limit && g[origin + stride * (z + 2)] >= 50) widths.push(z);
    }

    if (widths.length < length * 0.94) continue;
    widths.sort((a, b) => a - b);
    const lower = widths[Math.floor(widths.length * 0.02)];
    const upper = widths[Math.floor(widths.length * 0.98)];
    if (upper - lower > Math.max(5, depth * 0.009)) continue;

    const cut = upper + 1;
    let safe = true;
    for (let t = 0; t < length && safe; t += 1) {
      const origin = (vertical ? t * w : t) + (reverse ? (depth - 1) * (vertical ? 1 : w) : 0);
      let paper = false;
      for (let z = 0; z < cut; z += 1) {
        const v = g[origin + stride * z];
        if (v >= 60) paper = true;
        if (paper && v < 45) {
          safe = false;
          break;
        }
      }
    }
    if (safe) {
      box[side] = reverse ? depth - cut : cut;
      changed = true;
    }
  }
  return changed ? box : null;
}
