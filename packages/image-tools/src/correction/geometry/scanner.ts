import {
  createSurface,
  getContext2d,
  getImageDimensions,
  isWorkerScope,
  releaseSurface,
} from "../../core/surface.js";
import { nowMs, type ImageSource } from "../../core/types.js";
import type {
  CandidateQuality,
  DocumentCandidate,
  DocumentScanDiagnostic,
  Point2D,
  ScannerLine,
} from "../types.js";
import {
  cross,
  distance,
  forwardProject,
  inverseProject,
  isValidQuad,
  projectiveMatrix,
  quadArea,
  quadDimensions,
} from "./math.js";

export interface DocumentScanResult {
  points: Point2D[];
  diagnostic: DocumentScanDiagnostic;
}

interface LineFamily {
  s: number;
  c: number;
  members: ScannerLine[];
}

export interface ExternalPaperQuad {
  points: Point2D[];
  name: string;
  confidence?: number;
  fromNeuralSegmentation?: boolean;
}

/** Whether a point in unit-square coordinates lies inside [0, 1]² expanded by `eps`. */
function inside(p: Point2D | null, eps: number): p is Point2D {
  return Boolean(p && p[0] >= -eps && p[1] >= -eps && p[0] <= 1 + eps && p[1] <= 1 + eps);
}

/** Mean absolute deviation from the median. */
function dispersion(values: number[]): number {
  if (values.length < 2) return 0;
  const sorted = [...values];
  sorted.sort((a, b) => a - b);
  const med = sorted[sorted.length >> 1];
  let sum = 0;
  for (let j = 0; j < sorted.length; j += 1) sum += Math.abs(sorted[j] - med);
  return sum / sorted.length;
}

/** Lower is better: weighted line misalignment of a candidate quad. */
function merit(q: CandidateQuality): number {
  return q.residual + q.parallel * 0.35 + q.baseline * 0.15;
}

/**
 * Detect document paper boundaries and structural perspective lines.
 * Runs synchronously inside Web Workers (avoiding 4ms setTimeout timer clamping)
 * and time-slices only on the main thread for responsive legacy/IE UI.
 */
export function scanDocument(
  src: ImageSource,
  deskew: boolean,
  extraPaperQuads?: readonly ExternalPaperQuad[],
): Promise<DocumentScanResult> {
  const start = nowMs();
  const inWorker = isWorkerScope();
  const { width: srcWidth, height: srcHeight } = getImageDimensions(src);

  const k = Math.min(1, 560 / Math.max(srcWidth, srcHeight));
  const w = Math.max(2, Math.round(srcWidth * k));
  const h = Math.max(2, Math.round(srcHeight * k));
  const canvas = createSurface(w, h);
  const ctx = getContext2d(canvas, true);
  ctx.drawImage(src, 0, 0, w, h);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h);
  const ink: [number, number, boolean][] = [];
  const hist = new Uint32Array(256);

  for (let i = 0; i < g.length; i += 1) {
    const j = i * 4;
    const v = (77 * pixels[j] + 150 * pixels[j + 1] + 29 * pixels[j + 2]) >> 8;
    g[i] = v;
    hist[v] += 1;
  }

  const sat = (j: number): number =>
    Math.max(pixels[j], pixels[j + 1], pixels[j + 2]) -
    Math.min(pixels[j], pixels[j + 1], pixels[j + 2]);

  for (let y = 2; y < h - 2; y += 1) {
    for (let x = 2; x < w - 2; x += 1) {
      const i = y * w + x;
      const j = i * 4;
      const v = g[i];
      const l = g[i - 2];
      const r = g[i + 2];
      const up = g[i - 2 * w];
      const down = g[i + 2 * w];
      const min = Math.min(pixels[j], pixels[j + 1], pixels[j + 2]);
      const max = Math.max(pixels[j], pixels[j + 1], pixels[j + 2]);
      const chroma = max - min;
      if (
        Math.max(Math.min(l, r), Math.min(up, down)) - v >= 12 ||
        (chroma >= 18 &&
          Math.max(l, r, up, down) - v >= 5 &&
          chroma - Math.min(sat(j - 8), sat(j + 8), sat(j - 8 * w), sat(j + 8 * w)) >= 7)
      ) {
        if ((x + y * 3) % 5 === 0) {
          ink.push([x, y, chroma >= 18 && Math.max(l, r, up, down) >= 115]);
        }
      }
    }
  }
  releaseSurface(canvas);

  const full: Point2D[] = [
    [0, 0],
    [w - 1, 0],
    [w - 1, h - 1],
    [0, h - 1],
  ];
  const candidates: DocumentCandidate[] = [{ name: "保留原图 / 仅阅读方向", p: full }];
  let lines: ScannerLine[] = [];

  const yieldMainThread = (): Promise<void> =>
    inWorker
      ? Promise.resolve()
      : new Promise<void>((resolve) => {
          setTimeout(resolve, 0);
        });

  const meet = (a: { m: number; b0: number }, b: { m: number; b0: number }): Point2D => {
    const A = a.b0 - (a.m * w) / 2;
    const B = b.b0 - (b.m * h) / 2;
    const D = 1 - a.m * b.m;
    const X = (B + b.m * A) / D;
    return [X, A + a.m * X];
  };

  const pushCandidate = (
    p: Point2D[],
    name: string,
    paper: boolean,
    neural = false,
    neuralConfidence?: number,
  ): void => {
    if (
      !p.every((q) => Number.isFinite(q[0] + q[1])) ||
      !isValidQuad(p) ||
      quadArea(p) < w * h * 0.11
    ) {
      return;
    }
    if (!neural && candidates.some((c) => p.every((q, idx) => distance(q, c.p[idx]) < 4))) {
      return;
    }
    candidates.push({
      p,
      name,
      paper,
      ...(neural ? { neural: true, neuralConfidence } : {}),
    });
  };

  async function runHough(vertical: boolean, paper: boolean): Promise<void> {
    const L = vertical ? h : w;
    const D = vertical ? w : h;
    const ts: number[] = [];
    const zs: number[] = [];
    const signs: number[] = [];
    const bins = D + L + 8;
    const off = (L >> 1) + 4;
    const at = (t: number, z: number): number => (vertical ? g[t * w + z] : g[z * w + t]);

    for (let t = 6; t < L - 6; t += 1) {
      for (let z = 6; z < D - 6; z += 1) {
        const c = at(t, z);
        const a1 = at(t, z - 2);
        const a2 = at(t, z + 2);
        const a3 = at(t, z - 5);
        const a4 = at(t, z + 5);
        let step: number;
        if (paper) {
          step = a2 - a1;
          if (
            Math.abs(step) < 8 ||
            Math.abs(a3 - a1) > Math.abs(step) * 0.65 ||
            Math.abs(a4 - a2) > Math.abs(step) * 0.65 ||
            Math.max(a1, a2) < 115 ||
            Math.abs(at(t - 2, z) - at(t + 2, z)) > Math.abs(step) * 0.85
          ) {
            continue;
          }
        } else {
          step = 1;
          if (Math.min(a1, a2) - c < 16 || Math.min(at(t - 2, z), at(t + 2, z)) - c > 13) {
            continue;
          }
        }
        ts.push(t);
        zs.push(z);
        signs.push(step < 0 ? 1 : 0);
      }
    }

    const peaks: [number, number, number, number][] = [];
    const acc = new Uint16Array(bins * 2);
    const clearAcc = () => {
      if (typeof acc.fill === "function") acc.fill(0);
      else for (let i = 0; i < acc.length; i += 1) acc[i] = 0;
    };

    let began = nowMs();
    for (let angle = -24; angle <= 24; angle += 1) {
      clearAcc();
      const m = Math.tan((angle * Math.PI) / 180);
      for (let j = 0; j < ts.length; j += 1) {
        const b = Math.round(zs[j] - m * (ts[j] - L / 2)) + off;
        acc[b + signs[j] * bins] += 1;
      }
      const threshold = Math.max(12, L * (paper ? 0.12 : 0.085));
      for (let s = 0; s < (paper ? 2 : 1); s += 1) {
        const base = s * bins;
        for (let b = 2; b < bins - 2; b += 1) {
          const votes = acc[base + b];
          if (votes >= threshold && votes >= acc[base + b - 1] && votes > acc[base + b + 1]) {
            peaks.push([m, b - off, votes, s]);
          }
        }
      }
      if (!inWorker && nowMs() - began >= 14) {
        await yieldMainThread();
        began = nowMs();
      }
    }

    peaks.sort((a, b) => b[2] - a[2]);
    const found: ScannerLine[] = [];
    const maxPeaks = Math.min(peaks.length, 180);
    const maxFound = paper ? 18 : 25;
    began = nowMs();

    for (let index = 0; index < maxPeaks && found.length < maxFound; index += 1) {
      const p = peaks[index];
      let m = p[0];
      let b = p[1];
      if (
        found.some((f) => f.sign === p[3] && Math.abs(f.b0 - b) < 5 && Math.abs(f.m - m) < 0.045)
      ) {
        continue;
      }
      let tx = 0;
      let zx = 0;
      let tt = 0;
      let tz = 0;
      let count = 0;
      let first = L;
      let last = 0;
      let previous = -1;
      let distinct = 0;
      const occupied = new Uint8Array(32);

      for (let j = 0; j < ts.length; j += 1) {
        const t = ts[j];
        const z = zs[j];
        const coord = t - L / 2;
        if (signs[j] !== p[3] || Math.abs(z - b - m * coord) > 1.55) continue;
        tx += coord;
        zx += z;
        tt += coord * coord;
        tz += coord * z;
        count += 1;
        if (t !== previous) {
          distinct += 1;
          previous = t;
        }
        if (t < first) first = t;
        if (t > last) last = t;
        occupied[Math.floor((t * 32) / L)] = 1;
      }

      let used = 0;
      for (let j = 0; j < 32; j += 1) used += occupied[j];
      const denom = count * tt - tx * tx;
      if (last - first >= L * (paper ? 0.23 : 0.2) && used >= 7 && denom > 0) {
        m = (count * tz - tx * zx) / denom;
        b = (zx - m * tx) / count;
        const point = (tVal: number): Point2D => {
          const zVal = b + m * (tVal - L / 2);
          return vertical ? [zVal, tVal] : [tVal, zVal];
        };
        const density = distinct / (last - first + 1);
        found.push({
          a: point(first),
          b: point(last),
          m,
          b0: b,
          support: Math.min(1, used / Math.max(1, ((last - first) * 32) / L)),
          vertical,
          paper,
          sign: p[3],
          density,
          weight: Math.min(L, last - first) * density * density,
          span: [first, last],
        });
      }

      if (!inWorker && nowMs() - began >= 14) {
        await yieldMainThread();
        began = nowMs();
      }
    }
    lines = lines.concat(found);
  }

  async function runContours(): Promise<void> {
    let score = -1;
    let split = 0;
    let total = 0;
    let sum = 0;
    for (let t = 0; t < 256; t += 1) {
      total += hist[t];
      sum += t * hist[t];
    }
    let left = 0;
    let s = 0;
    for (let t = 0; t < 256; t += 1) {
      left += hist[t];
      s += t * hist[t];
      if (!left || left === total) continue;
      const diff = s / left - (sum - s) / (total - left);
      const variance = left * (total - left) * diff * diff;
      if (variance > score) {
        score = variance;
        split = t;
      }
    }

    const thresholds = [split, Math.round((split + 255) * 0.5)];
    const queue = new Int32Array(w * h);
    const visited = new Uint8Array(w * h);

    for (let pass = 0; pass < thresholds.length; pass += 1) {
      const level = thresholds[pass];
      const id = pass + 1;
      const components: { p: Point2D[]; n: number }[] = [];

      for (let i = 0; i < g.length; i += 1) {
        if (g[i] <= level || visited[i] === id) continue;
        let head = 0;
        let tail = 1;
        const corners: Point2D[] = [
          [0, 0],
          [0, 0],
          [0, 0],
          [0, 0],
        ];
        const ext = [Infinity, Infinity, Infinity, Infinity];
        queue[0] = i;
        visited[i] = id;

        const addNeighbor = (ni: number) => {
          if (g[ni] > level && visited[ni] !== id) {
            visited[ni] = id;
            queue[tail] = ni;
            tail += 1;
          }
        };

        while (head < tail) {
          const idx = queue[head];
          head += 1;
          const y = (idx / w) | 0;
          const x = idx - y * w;
          const a = x + y;
          const b = y - x;
          if (a < ext[0]) {
            ext[0] = a;
            corners[0] = [x, y];
          }
          if (b < ext[1]) {
            ext[1] = b;
            corners[1] = [x, y];
          }
          if (-a < ext[2]) {
            ext[2] = -a;
            corners[2] = [x, y];
          }
          if (-b < ext[3]) {
            ext[3] = -b;
            corners[3] = [x, y];
          }
          if (x > 0) addNeighbor(idx - 1);
          if (x < w - 1) addNeighbor(idx + 1);
          if (y > 0) addNeighbor(idx - w);
          if (y < h - 1) addNeighbor(idx + w);
        }
        if (tail > w * h * 0.085) components.push({ p: corners, n: tail });
      }

      components.sort((a, b) => b.n - a.n);
      components.slice(0, 7).forEach((c) => {
        const areaVal = quadArea(c.p);
        if (c.n / Math.max(1, areaVal) > 0.52 && areaVal < w * h * 0.97) {
          pushCandidate(c.p, "亮区轮廓", true);
        }
      });

      if (!inWorker) await yieldMainThread();
    }
  }

  function pushEdgeCombination(
    top: { m: number; b0: number },
    bottom: { m: number; b0: number },
    left: { m: number; b0: number },
    right: { m: number; b0: number },
    inferred: boolean,
  ): void {
    if (bottom.b0 - top.b0 < h * 0.24 || right.b0 - left.b0 < w * 0.24) return;
    pushCandidate(
      [meet(top, left), meet(top, right), meet(bottom, right), meet(bottom, left)],
      inferred ? "三边与安全外沿" : "内部纸边组合",
      true,
    );
  }

  function runInternalEdges(): void {
    const edge = lines.filter((l) => l.paper && (l.support ?? 0) >= 0.5);
    const sides = (vertical: boolean, sign: number) =>
      edge.filter((l) => l.vertical === vertical && l.sign === sign).slice(0, 5);
    const T = sides(false, 0);
    const B = sides(false, 1);
    const L = sides(true, 0);
    const R = sides(true, 1);

    for (let t = 0; t <= T.length; t += 1) {
      for (let b = 0; b <= B.length; b += 1) {
        for (let l = 0; l <= L.length; l += 1) {
          for (let r = 0; r <= R.length; r += 1) {
            const missing =
              (t === T.length ? 1 : 0) +
              (b === B.length ? 1 : 0) +
              (l === L.length ? 1 : 0) +
              (r === R.length ? 1 : 0);
            if (missing > 1) continue;
            pushEdgeCombination(
              T[t] || { m: 0, b0: 0 },
              B[b] || { m: 0, b0: h - 1 },
              L[l] || { m: 0, b0: 0 },
              R[r] || { m: 0, b0: w - 1 },
              missing > 0,
            );
          }
        }
      }
    }
  }

  async function runBaselines(): Promise<void> {
    const mask = new Uint8Array(w * h);
    const queue = new Int32Array(w * h);
    const glyphs: Point2D[] = [];

    for (let y = 4; y < h - 4; y += 1) {
      for (let x = 4; x < w - 4; x += 1) {
        const i = y * w + x;
        if (g[i] < 215 && Math.max(g[i - 4], g[i + 4], g[i - 4 * w], g[i + 4 * w]) - g[i] > 24) {
          mask[i] = 1;
        }
      }
    }

    for (let i = 0; i < mask.length; i += 1) {
      if (!mask[i]) continue;
      let head = 0;
      let tail = 1;
      let x0 = w;
      let x1 = 0;
      let y0 = h;
      let y1 = 0;
      queue[0] = i;
      mask[i] = 0;

      const add = (idx: number) => {
        if (mask[idx]) {
          mask[idx] = 0;
          queue[tail] = idx;
          tail += 1;
        }
      };

      while (head < tail) {
        const q = queue[head];
        head += 1;
        const y = (q / w) | 0;
        const x = q - y * w;
        if (x < x0) x0 = x;
        if (x > x1) x1 = x;
        if (y < y0) y0 = y;
        if (y > y1) y1 = y;
        add(q - 1);
        add(q + 1);
        add(q - w);
        add(q + w);
      }

      const height = y1 - y0 + 1;
      const width = x1 - x0 + 1;
      if (
        tail >= 6 &&
        width >= 2 &&
        height >= 4 &&
        height <= Math.min(28, h * 0.085) &&
        width <= height * 1.8
      ) {
        glyphs.push([(x0 + x1) / 2, y1]);
      }
    }

    if (glyphs.length < 20) return;

    const solutions: { s: number; m: number; votes: Uint16Array }[] = [];
    const bins = h + w + 6;
    const off = (w >> 1) + 3;
    let began = nowMs();

    for (let angle = -15; angle <= 15; angle += 0.5) {
      const m = Math.tan((angle * Math.PI) / 180);
      const votes = new Uint16Array(bins);
      for (let j = 0; j < glyphs.length; j += 1) {
        const p = glyphs[j];
        const b = Math.round((p[1] - m * (p[0] - w / 2)) / 2) + off;
        votes[b] += 1;
      }
      let score = 0;
      for (let j = 1; j < bins - 1; j += 1) {
        if (votes[j] >= 6 && votes[j] >= votes[j - 1] && votes[j] > votes[j + 1]) {
          score += votes[j] * votes[j];
        }
      }
      solutions.push({ s: score, m, votes });
      if (!inWorker && nowMs() - began >= 14) {
        await yieldMainThread();
        began = nowMs();
      }
    }

    solutions.sort((a, b) => b.s - a.s);
    const best = solutions[0];
    const median = solutions[solutions.length >> 1].s;
    if (best.s < Math.max(90, median * 1.35)) return;

    const tracks: ScannerLine[] = [];
    for (let bin = 1; bin < bins - 1; bin += 1) {
      if (
        best.votes[bin] >= 6 &&
        best.votes[bin] >= best.votes[bin - 1] &&
        best.votes[bin] > best.votes[bin + 1]
      ) {
        let xs = 0;
        let ys = 0;
        let xx = 0;
        let xy = 0;
        let n = 0;
        let left = w;
        let right = 0;
        const b0 = (bin - off) * 2;
        for (let i = 0; i < glyphs.length; i += 1) {
          const p = glyphs[i];
          const x = p[0] - w / 2;
          if (Math.abs(p[1] - best.m * x - b0) > 1.2) continue;
          xs += x;
          ys += p[1];
          xx += x * x;
          xy += x * p[1];
          n += 1;
          if (p[0] < left) left = p[0];
          if (p[0] > right) right = p[0];
        }
        const denom = n * xx - xs * xs;
        if (n < 6 || right - left < w * 0.21 || denom <= 0) continue;
        const m = (n * xy - xs * ys) / denom;
        const b = (ys - m * xs) / n;
        if (Math.abs(m - best.m) > 0.012 || tracks.some((l) => Math.abs(l.b0 - b) < 6)) continue;
        tracks.push({
          a: [left, b + m * (left - w / 2)],
          b: [right, b + m * (right - w / 2)],
          m,
          b0: b,
          vertical: false,
          paper: false,
          text: true,
          weight: (right - left) * 0.65,
        });
      }
    }
    if (tracks.length >= 3) lines = lines.concat(tracks.slice(0, 24));
  }

  function fitFamily(ls: ScannerLine[]): LineFamily | null {
    let best: LineFamily | null = null;
    for (let i = 0; i < ls.length; i += 1) {
      for (let j = i + 1; j < ls.length; j += 1) {
        const gap = ls[j].b0 - ls[i].b0;
        if (Math.abs(gap) < Math.min(w, h) * 0.18) continue;
        const s = (ls[j].m - ls[i].m) / gap;
        const c = ls[i].m - s * (ls[i].b0 - (ls[i].vertical ? w : h) / 2);
        const members = ls.filter(
          (l) => Math.abs(l.m - c - s * (l.b0 - (l.vertical ? w : h) / 2)) < 0.014,
        );
        if (members.length >= 3 && (!best || members.length > best.members.length)) {
          best = { s, c, members };
        }
      }
    }
    if (!best || best.members.length < ls.length * 0.6) return null;
    let x = 0;
    let y = 0;
    let xx = 0;
    let xy = 0;
    const n = best.members.length;
    for (const l of best.members) {
      const b = l.b0 - (l.vertical ? w : h) / 2;
      x += b;
      y += l.m;
      xx += b * b;
      xy += b * l.m;
    }
    best.s = (n * xy - x * y) / (n * xx - x * x);
    best.c = (y - best.s * x) / n;
    return best;
  }

  function padFrame(frame: Point2D[], name: string): void {
    if (!isValidQuad(frame)) return;
    const m = projectiveMatrix(frame);
    const uv = full.map((q) => inverseProject(m, q));
    if (!uv.every((q): q is Point2D => Boolean(q && Number.isFinite(q[0] + q[1])))) return;
    const xs = uv.map((q) => q[0]);
    const ys = uv.map((q) => q[1]);
    const a = Math.min(...xs);
    const b = Math.max(...xs);
    const c = Math.min(...ys);
    const d = Math.max(...ys);
    pushCandidate(
      [
        forwardProject(m, a, c),
        forwardProject(m, b, c),
        forwardProject(m, b, d),
        forwardProject(m, a, d),
      ],
      name,
      false,
    );
  }

  const sampleGray = (x: number, y: number): number => g[Math.round(y) * w + Math.round(x)];

  function boundarySupport(a: Point2D, b: Point2D): number {
    const length = distance(a, b);
    const nx = (b[1] - a[1]) / length;
    const ny = (a[0] - b[0]) / length;
    let hits = 0;
    let count = 0;
    let frame = 0;
    for (let i = 2; i <= 23; i += 1) {
      const x = a[0] + ((b[0] - a[0]) * i) / 25;
      const y = a[1] + ((b[1] - a[1]) * i) / 25;
      if (x < 4 || x > w - 5 || y < 4 || y > h - 5) {
        frame += 1;
        continue;
      }
      count += 1;
      const inner = sampleGray(x - nx * 3, y - ny * 3);
      const outer = sampleGray(x + nx * 3, y + ny * 3);
      if (inner - outer >= 7 && inner >= 115) hits += 1;
    }
    return count >= 12 ? hits / count : frame >= 16 ? -1 : 0;
  }

  function edgeQuality(c: DocumentCandidate): number {
    let support = 0;
    let seen = 0;
    const p = c.p;
    if (p.some((q) => q[0] < -2 || q[1] < -2 || q[0] > w + 1 || q[1] > h + 1)) return 0;
    for (let j = 0; j < 4; j += 1) {
      const s = boundarySupport(p[j], p[(j + 1) % 4]);
      if (s >= 0.53) {
        seen += 1;
        support += s;
      } else if (s >= 0) {
        return 0;
      }
    }
    return seen >= 3 ? support / 4 : 0;
  }

  async function selectBest(): Promise<DocumentScanResult> {
    const hs = lines.filter((l) => !l.paper && !l.vertical);
    const vs = lines.filter((l) => !l.paper && l.vertical);
    const structure = hs.concat(vs);
    const hf =
      fitFamily(hs.filter((l) => (l.density ?? 0) >= 0.7)) || fitFamily(hs.filter((l) => l.text));
    const vf = fitFamily(vs.filter((l) => (l.density ?? 0) >= 0.7));
    const reliable = structure.filter((l) => l.text || (l.density ?? 0) >= 0.63);
    const angles = (reliable.length >= 3 ? reliable : structure).map(
      (l) => Math.atan(l.m) * (l.vertical ? -1 : 1),
    );
    angles.sort((a, b) => a - b);
    const theta = angles[Math.floor(angles.length / 2)] || 0;
    const cx = (w - 1) / 2;
    const cy = (h - 1) / 2;

    if (deskew && angles.length >= 3 && Math.abs(theta) > 0.006 && Math.abs(theta) < 0.26) {
      const co = Math.cos(theta);
      const si = Math.sin(theta);
      padFrame(
        full.map((p): Point2D => {
          const x = p[0] - cx;
          const y = p[1] - cy;
          return [cx + co * x - si * y, cy + si * x + co * y];
        }),
        "仅小角度纠偏",
      );
    }

    if (deskew && hf && vf) {
      const denom = 1 - hf.c * vf.c;
      const gx = (hf.s - hf.c * vf.s) / denom;
      const gy = (vf.s - vf.c * hf.s) / denom;
      const perspective = Math.abs(gx) * w + Math.abs(gy) * h;
      if (perspective > 0.028 && perspective < 0.39 && Math.abs(hf.c + vf.c) < 0.23) {
        for (const strength of [1, 0.7, 0.45]) {
          padFrame(
            full.map((p): Point2D => {
              const u = p[0] - cx;
              const v = p[1] - cy;
              const x = u + vf.c * v * strength;
              const y = hf.c * u * strength + v;
              const z = 1 - strength * (gx * x + gy * y);
              return [cx + x / z, cy + y / z];
            }),
            `结构消失点透视 ${Math.round(strength * 100)}%`,
          );
        }
      }
    }

    for (const c of candidates) {
      if (c.paper) {
        const geometricEdge = edgeQuality(c);
        c.geometricEdge = geometricEdge;
        // Neural quads with strong confidence (>= 0.70) bypass grayscale-only edge gating
        // (needed for light-wood / colored desks), but their actual score uses true geometricEdge
        // plus proportional background-removal merit so they never override straighter classical fits.
        c.edge =
          c.neural && (c.neuralConfidence ?? 0) >= 0.7
            ? Math.max(geometricEdge, 0.5)
            : geometricEdge;
      }
    }
    const papers = candidates.filter((c) => (c.edge ?? 0) > 0);
    papers.sort((a, b) => (b.edge ?? 0) - (a.edge ?? 0));

    const neuralPapers = papers.filter((c) => c.neural);
    const classicalPapers = papers.filter((c) => !c.neural).slice(0, 30);
    const ranked = [candidates[0]].concat(
      candidates.filter((c, i) => i > 0 && !c.paper),
      neuralPapers,
      classicalPapers,
    );

    const quality = (c: DocumentCandidate): CandidateQuality => {
      const m = projectiveMatrix(c.p);
      const d = quadDimensions(c.p);
      let retain = 0;
      let blank = 0;
      let small = Infinity;
      let big = 0;
      let stretch = 1;
      let cluster = 0;
      let colored = 0;
      const lossTiles: Record<string, number> = {};
      let weight = 0;
      let error = 0;
      let excluded = 0;
      const bands: [number[], number[]] = [[], []];
      const textAngles: number[] = [];

      for (let j = 0; j < ink.length; j += 1) {
        const point = ink[j];
        if (inside(inverseProject(m, point), 0.001)) {
          retain += 1;
          continue;
        }
        const key = `${Math.floor(point[0] / 14)}/${Math.floor(point[1] / 14)}`;
        lossTiles[key] = (lossTiles[key] || 0) + 1;
        if (lossTiles[key] > cluster) cluster = lossTiles[key];
        if (point[2]) colored += 1;
      }

      for (const l of structure) {
        const a = inverseProject(m, l.a);
        const b = inverseProject(m, l.b);
        if (!inside(a, 0.015) || !inside(b, 0.015)) {
          excluded += l.weight;
          continue;
        }
        const dx = (b[0] - a[0]) * d[0];
        const dy = (b[1] - a[1]) * d[1];
        const angle = l.vertical ? Math.atan2(dx, Math.abs(dy)) : Math.atan2(dy, Math.abs(dx));
        error += Math.abs(angle) * l.weight;
        weight += l.weight;
        bands[l.vertical ? 1 : 0].push(angle);
        if (l.text) textAngles.push(angle);
      }

      for (let y = 0; y < 11; y += 1) {
        for (let x = 0; x < 11; x += 1) {
          const u = (x + 0.5) / 11;
          const v = (y + 0.5) / 11;
          const p = forwardProject(m, u, v);
          if (p[0] < -0.5 || p[1] < -0.5 || p[0] > w - 0.5 || p[1] > h - 0.5) blank += 1;
          const a = forwardProject(m, u + 0.001, v);
          const b = forwardProject(m, u, v + 0.001);
          const scale = Math.abs(cross(p, a, b));
          if (scale < small) small = scale;
          if (scale > big) big = scale;
          const e = ((a[0] - p[0]) * (a[0] - p[0]) + (a[1] - p[1]) * (a[1] - p[1])) / (d[0] * d[0]);
          const f = ((b[0] - p[0]) * (b[0] - p[0]) + (b[1] - p[1]) * (b[1] - p[1])) / (d[1] * d[1]);
          const determinant = scale / (d[0] * d[1]);
          const trace = e + f;
          const candidateStretch =
            (trace + Math.sqrt(Math.max(0, trace * trace - 4 * determinant * determinant))) /
            (2 * determinant);
          if (candidateStretch > stretch) stretch = candidateStretch;
        }
      }

      return {
        cluster,
        colored,
        retain: ink.length ? retain / ink.length : 1,
        residual: error / Math.max(1, weight),
        parallel: (dispersion(bands[0]) + dispersion(bands[1])) / 2,
        baseline: dispersion(textAngles),
        lost: excluded / Math.max(1, excluded + weight),
        blank: blank / 121,
        scale: big / small,
        stretch,
      };
    };

    let base = ranked[0];
    let best = ranked[0];
    let began = nowMs();

    for (let index = 0; index < ranked.length; index += 1) {
      const c = ranked[index];
      const q = quality(c);
      c.q = q;
      const loss = 1 - q.retain;
      if (index === 0) {
        base = c;
        best = c;
        c.score = 0;
        continue;
      }
      const baseQuality = base.q!;
      const gain = merit(baseQuality) - merit(q);
      // When neural segmentation AND classical bright-paper-vs-darker-exterior edge contrast
      // both strongly confirm the 4 paper borders, with zero structural text/table lines lost
      // and strictly positive alignment gain, outside pixels are textured desk background (e.g. wood grain).
      const confirmedExteriorDesk =
        Boolean(c.neural) &&
        (c.neuralConfidence ?? 0) >= 0.85 &&
        (c.geometricEdge ?? 0) >= 0.72 &&
        q.lost <= 0.04 &&
        gain >= 0.002;
      if (
        !Number.isFinite(q.scale) ||
        q.scale > 2.6 ||
        !Number.isFinite(q.stretch) ||
        q.stretch > 1.75 ||
        q.blank > 0.3
      ) {
        c.rejected = "拉伸或白边过大";
      } else if (
        !confirmedExteriorDesk &&
        (loss > 0.012 || q.lost > 0.12 || q.cluster >= 4 || q.colored >= 2)
      ) {
        c.rejected = "有内容或结构线可能被切掉";
      } else if (c.neural) {
        const areaRatio = quadArea(c.p) / (w * h);
        const bgRemoved = Math.max(0, 1 - areaRatio);
        const conf = c.neuralConfidence ?? 0;
        const geoEdge = c.geometricEdge ?? 0;
        if (areaRatio > 0.94) {
          c.rejected = "分割区域接近全图，无需神经网络透视";
        } else if (gain < -0.006 || (bgRemoved < 0.12 && gain < 0)) {
          c.rejected = "神经网络透视使文档结构变差";
        } else {
          // De-biased hybrid score: reward true structural gain + genuine background removal
          // (no flat artificial edge bonus that could beat sub-pixel classical deskew).
          const inkPenalty = confirmedExteriorDesk ? 0 : 0.34 * loss;
          c.score =
            gain +
            0.012 * geoEdge +
            0.075 * Math.min(0.35, bgRemoved) * conf -
            inkPenalty -
            0.035 * q.blank -
            0.012 * (q.scale - 1) -
            0.015 * (q.stretch - 1);
        }
      } else if (c.paper) {
        if (gain < -0.012) {
          c.rejected = "纸边变换使结构变差";
        } else {
          c.score =
            gain +
            0.032 * (c.edge ?? 0) +
            0.01 * (1 - quadArea(c.p) / (w * h)) -
            0.34 * loss -
            0.035 * q.blank -
            0.009 * (q.scale - 1) -
            0.012 * (q.stretch - 1);
        }
      } else if (structure.length < 3 || gain < Math.max(0.005, merit(baseQuality) * 0.15)) {
        c.rejected = "结构改善不足";
      } else {
        c.score = gain - 0.045 * q.blank - 0.012 * (q.scale - 1) - 0.012 * (q.stretch - 1);
      }

      if (!c.rejected && (c.score ?? -Infinity) > (best.score ?? 0) + 0.001) {
        best = c;
      }

      if (!inWorker && nowMs() - began >= 14) {
        await yieldMainThread();
        began = nowMs();
      }
    }

    const rejected = candidates.filter((c) => c.paper && !c.edge);
    for (const c of rejected.slice(0, 12)) {
      c.rejected = "连续纸边证据不足";
      ranked.push(c);
    }

    const diagnostic: DocumentScanDiagnostic = {
      w,
      h,
      lines,
      counts: `${[hs.length, vs.length, hs.filter((l) => l.text).length].join("/")}（连续 ${
        hs.filter((l) => (l.density ?? 0) >= 0.7).length
      }/${vs.filter((l) => (l.density ?? 0) >= 0.7).length}）`,
      families: [hf, vf].map((f) => (f ? `${f.members.length}@${f.s.toFixed(6)}` : "—")).join("/"),
      ranked,
      best,
      ms: Math.round(nowMs() - start),
      reason:
        best === base
          ? "缺少可安全采用的几何改善"
          : best.paper
            ? "纸边成立，内容保留与结构残差通过检查"
            : "结构残差改善，内容保留与拉伸检查通过",
    };

    const scaledPoints: Point2D[] = best.p.map((q) => [
      (q[0] * (srcWidth - 1)) / (w - 1),
      (q[1] * (srcHeight - 1)) / (h - 1),
    ]);

    return { points: scaledPoints, diagnostic };
  }

  return (async () => {
    await runHough(false, true);
    await runHough(true, true);
    await runHough(false, false);
    await runHough(true, false);
    await runContours();
    if (extraPaperQuads && extraPaperQuads.length) {
      for (const quad of extraPaperQuads) {
        const mapped: Point2D[] = quad.points.map(([nx, ny]) => [nx * (w - 1), ny * (h - 1)]);
        pushCandidate(
          mapped,
          quad.name,
          true,
          Boolean(quad.fromNeuralSegmentation),
          quad.confidence,
        );
      }
    }
    runInternalEdges();
    await runBaselines();
    return selectBest();
  })();
}
