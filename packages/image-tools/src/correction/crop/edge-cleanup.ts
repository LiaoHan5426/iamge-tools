import { pixelChroma, quantile, trimmedMeanRgb } from "../../core/pixel.js";
import { getContext2d } from "../../core/surface.js";
import type { CanvasSurface } from "../../core/types.js";

export { paintFramePadding, paperEdgeColors, type PaperColorSampler } from "./frame-padding.js";

function cleanThinEdgeBand(
  surface: CanvasSurface,
  onChange: () => void,
  maxDepth: number,
  minReference: number,
  maxEdge: number,
  scanner?: boolean,
  deep?: boolean,
): number {
  const width = surface.width;
  const height = surface.height;
  const context = getContext2d(surface, true);
  if (Math.min(width, height) < 64) return 0;

  const band = maxDepth + 12;
  let painted = 0;
  let notified = false;

  for (let side = 0; side < 4; side += 1) {
    const vertical = side === 0 || side === 2;
    const reverse = side >= 2;
    const length = vertical ? height : width;
    const x = vertical && reverse ? width - band : 0;
    const y = !vertical && reverse ? height - band : 0;
    const bw = vertical ? band : width;
    const bh = vertical ? height : band;
    const raster = context.getImageData(x, y, bw, bh);
    const pixels = raster.data;
    const depths = new Uint16Array(length);
    const thresholds = new Uint8Array(length);

    const index = (z: number, t: number): number => {
      const across = reverse ? band - 1 - z : z;
      return (vertical ? t * bw + across : across * bw + t) * 4;
    };
    const gray = (i: number): number =>
      (pixels[i] * 77 + pixels[i + 1] * 150 + pixels[i + 2] * 29) >> 8;

    const prefixes = scanner ? new Uint16Array(length) : null;
    const first = scanner ? 0 : 3;
    const last = scanner ? length : length - 3;

    for (let t = first; t < last; t += 1) {
      if (scanner && prefixes) {
        let depth = 0;
        while (depth < maxDepth && gray(index(depth, t)) >= 215) depth += 1;
        const prefix = depth;
        while (depth < maxDepth && depth - prefix < 3 && gray(index(depth, t)) >= 92) depth += 1;
        const darkStart = depth;
        while (depth < maxDepth && gray(index(depth, t)) < 92) depth += 1;
        if (depth === maxDepth || depth === darkStart || (darkStart && depth - darkStart < 3)) {
          continue;
        }
        // Step past up to 2px of anti-aliased transition so no dark hairline remains.
        let aa = 0;
        while (aa < 2 && depth < maxDepth && gray(index(depth, t)) < 145) {
          depth += 1;
          aa += 1;
        }
        prefixes[t] = darkStart;
        let paper = 0;
        let tinted = 0;
        for (let k = 1; k <= 14; k += 1) {
          const sample = index(Math.min(band - 1, depth + k), t);
          if (gray(sample) >= minReference) paper += 1;
          const high = Math.max(pixels[sample], pixels[sample + 1], pixels[sample + 2]);
          const low = Math.min(pixels[sample], pixels[sample + 1], pixels[sample + 2]);
          if (high >= 200 && high - low >= 40 && gray(sample) >= 160) tinted += 1;
        }
        if (paper >= 8 || tinted >= 8) {
          depths[t] = depth;
          thresholds[t] = tinted >= 8 ? 150 : minReference;
        }
        continue;
      }

      const refs: number[] = [];
      for (let dt = -2; dt <= 2; dt += 1) {
        for (let z = maxDepth + 3; z < band; z += 2) {
          refs.push(gray(index(z, t + dt)));
        }
      }
      refs.sort((a, b) => a - b);
      const reference = refs[refs.length >> 1];
      const edge = gray(index(0, t));
      if (reference < minReference || edge > maxEdge || reference - edge < 34) continue;
      const threshold = Math.max(45, Math.round(reference - 24));
      let depth = 0;
      while (depth < maxDepth && gray(index(depth, t)) < threshold) depth += 1;
      if (!depth || (depth === maxDepth && gray(index(depth, t)) < threshold)) continue;

      if (deep) {
        let tinted = 0;
        for (let z = 0; z < depth; z += 1) {
          const i = index(z, t);
          if (
            Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) -
              Math.min(pixels[i], pixels[i + 1], pixels[i + 2]) >
            85
          ) {
            tinted += 1;
          }
        }
        if (tinted > depth * 0.35) continue;
      }

      let light = 0;
      for (let look = 0; look < 5; look += 1) {
        if (gray(index(depth + look, t)) >= threshold) light += 1;
      }
      if (light < 4 || gray(index(depth, t)) - edge < 26) continue;
      depths[t] = depth;
      thresholds[t] = threshold;
    }

    let count = 0;
    const near = Math.max(16, Math.round(length * 0.024));
    let plannedTotal = 0;
    for (let start = first; start < last;) {
      if (!depths[start]) {
        start += 1;
        continue;
      }
      let end = start + 1;
      const slop = deep ? 5 : 2;
      while (end < last && depths[end] && Math.abs(depths[end] - depths[end - 1]) <= slop) {
        end += 1;
      }
      let widest = 0;
      let prefixed = 0;
      if (scanner && prefixes) {
        for (let t = start; t < end; t += 1) {
          widest = Math.max(widest, depths[t] - prefixes[t]);
          if (prefixes[t]) prefixed += 1;
        }
      }
      const required = deep
        ? Math.max(40, Math.round(length * 0.12))
        : prefixed
          ? Math.max(near, length * 0.04)
          : near;

      if (deep) {
        const band2: number[] = [];
        for (let t = start; t < end; t += 1) band2.push(depths[t]);
        band2.sort((a, b) => a - b);
        if (band2[band2.length >> 1] < Math.max(12, Math.round(Math.min(width, height) * 0.01))) {
          start = end;
          continue;
        }
      }

      if (
        end - start >= required &&
        (!scanner || widest >= Math.max(prefixed ? 12 : 5, Math.min(width, height) * 0.005))
      ) {
        for (let t = start; t < end; t += 1) plannedTotal += depths[t];
        for (let t = start; t < end; t += 1) {
          const depth = depths[t];
          const threshold = thresholds[t];
          const colors: number[] = [];
          const dzStart = depth >= 4 ? 3 : 1;
          for (let dt = -2; dt <= 2; dt += 1) {
            for (let dz = dzStart; dz <= dzStart + 9; dz += 1) {
              const i = index(
                Math.min(band - 1, depth + dz),
                Math.max(0, Math.min(length - 1, t + dt)),
              );
              if (gray(i) >= threshold) colors.push(i);
            }
          }
          if (colors.length < 10) continue;
          const [fillR, fillG, fillB] = trimmedMeanRgb(pixels, colors);
          for (let z = 0; z < depth; z += 1) {
            const i = index(z, t);
            pixels[i] = fillR;
            pixels[i + 1] = fillG;
            pixels[i + 2] = fillB;
            count += 1;
          }
        }
      }
      start = end;
    }

    if (deep && (plannedTotal > length * maxDepth * 0.45 || count < plannedTotal * 0.85)) {
      count = 0;
    }
    if (count) {
      if (!notified) {
        onChange();
        notified = true;
      }
      context.putImageData(raster, x, y);
      painted += count;
    }
  }
  return painted;
}

/**
 * Clean residual border-connected achromatic dark wedges, torn-corner shadows, and
 * scanner notches (e.g. tilted black strips or folded paper corners) backed by clean paper.
 */
function cleanDarkBorderWedges(surface: CanvasSurface, onChange: () => void): number {
  const width = surface.width;
  const height = surface.height;
  const short = Math.min(width, height);
  if (short < 96) return 0;

  const context = getContext2d(surface, true);
  const maxDepth = Math.min(160, Math.round(short * 0.16));
  const band = Math.min(short, maxDepth + 16);
  let painted = 0;
  let notified = false;

  for (let side = 0; side < 4; side += 1) {
    const vertical = side === 0 || side === 2;
    const reverse = side >= 2;
    const length = vertical ? height : width;
    const x = vertical && reverse ? width - band : 0;
    const y = !vertical && reverse ? height - band : 0;
    const bw = vertical ? band : width;
    const bh = vertical ? height : band;
    const raster = context.getImageData(x, y, bw, bh);
    const pixels = raster.data;
    const depths = new Uint16Array(length);

    const index = (z: number, t: number): number => {
      const across = reverse ? band - 1 - z : z;
      return (vertical ? t * bw + across : across * bw + t) * 4;
    };
    const gray = (i: number): number =>
      (pixels[i] * 77 + pixels[i + 1] * 150 + pixels[i + 2] * 29) >> 8;
    const chroma = (i: number): number => {
      const r = pixels[i];
      const gVal = pixels[i + 1];
      const b = pixels[i + 2];
      return Math.max(r, gVal, b) - Math.min(r, gVal, b);
    };

    for (let t = 0; t < length; t += 1) {
      let z = 0;
      // Allow up to 6px of anti-aliased / padded edge transition before hitting the dark wedge
      let hitDark = false;
      while (z <= 6 && z < maxDepth) {
        const idx = index(z, t);
        if (gray(idx) < 135 && chroma(idx) < 34) {
          hitDark = true;
          break;
        }
        z += 1;
      }
      if (!hitDark) continue;

      const edgeGray = gray(index(z, t));
      while (z < maxDepth) {
        const idx = index(z, t);
        if (gray(idx) >= 145 || chroma(idx) >= 38) break;
        z += 1;
      }
      if (z < 1 || z >= maxDepth) continue;

      // Verify clean paper directly behind the dark wedge (works on shadowed/grayish paper too)
      const refGrays: number[] = [];
      for (let k = 2; k <= 12 && z + k < band; k += 1) {
        const idx = index(z + k, t);
        const gv = gray(idx);
        if (gv >= 115 && chroma(idx) < 42) refGrays.push(gv);
      }
      if (refGrays.length < 7) continue;
      refGrays.sort((a, b) => a - b);
      const refMed = refGrays[refGrays.length >> 1];
      if (refMed < 120 || refMed - edgeGray < 42) continue;

      depths[t] = Math.min(band - 2, z + 1);
    }

    let count = 0;
    const minRun = Math.max(8, Math.round(length * 0.012));
    const minDeepNotchRun = Math.max(2, Math.round(length * 0.0025));
    for (let start = 0; start < length;) {
      if (!depths[start]) {
        start += 1;
        continue;
      }
      let end = start + 1;
      let maxD = depths[start];
      while (end < length && depths[end] && Math.abs(depths[end] - depths[end - 1]) <= 28) {
        if (depths[end] > maxD) maxD = depths[end];
        end += 1;
      }
      const runLen = end - start;
      // Require genuine wedge depth (>= 4px) for general runs, allow shorter runs for deep notches
      // (maxD >= 8) or crisp high-contrast dark slivers right on the border (runLen >= 4, maxD >= 2).
      if (
        (runLen >= minRun && maxD >= 4) ||
        (runLen >= minDeepNotchRun && maxD >= 8) ||
        (runLen >= 4 && maxD >= 2)
      ) {
        for (let t = start; t < end; t += 1) {
          const depth = depths[t];
          const samples: number[] = [];
          for (let dt = -3; dt <= 3; dt += 1) {
            const tt = Math.max(0, Math.min(length - 1, t + dt));
            for (let dz = 3; dz <= 12; dz += 2) {
              const zz = Math.min(band - 1, depth + dz);
              const idx = index(zz, tt);
              if (gray(idx) >= 115 && chroma(idx) < 42) samples.push(idx);
            }
          }
          if (samples.length < 6) continue;
          const [fillR, fillG, fillB] = trimmedMeanRgb(pixels, samples);
          for (let z = 0; z < depth; z += 1) {
            const idx = index(z, t);
            pixels[idx] = fillR;
            pixels[idx + 1] = fillG;
            pixels[idx + 2] = fillB;
            count += 1;
          }
        }
      }
      start = end;
    }

    if (count) {
      if (!notified) {
        onChange();
        notified = true;
      }
      context.putImageData(raster, x, y);
      painted += count;
    }
  }
  return painted;
}

/**
 * Clean thin diagonal corner seams/creases in the outer corners (e.g. from torn or
 * folded paper corners) when the corner is otherwise clean bright paper.
 */
function cleanCornerSeams(surface: CanvasSurface, onChange: () => void): number {
  const width = surface.width;
  const height = surface.height;
  const short = Math.min(width, height);
  if (short < 160) return 0;

  const size = Math.min(64, Math.round(short * 0.08));
  const context = getContext2d(surface, true);
  let painted = 0;
  let notified = false;

  for (let corner = 0; corner < 4; corner += 1) {
    const right = corner === 1 || corner === 3;
    const bottom = corner >= 2;
    const sx = right ? width - size : 0;
    const sy = bottom ? height - size : 0;
    const raster = context.getImageData(sx, sy, size, size);
    const pixels = raster.data;

    const grays: number[] = [];
    let darkCount = 0;
    for (let i = 0; i < pixels.length; i += 4) {
      const gv = (pixels[i] * 77 + pixels[i + 1] * 150 + pixels[i + 2] * 29) >> 8;
      grays.push(gv);
      if (gv < 195) darkCount += 1;
    }
    // Only clean sparse corner seams (< 12% dark pixels), never real text blocks.
    if (darkCount === 0 || darkCount > size * size * 0.12) continue;

    const paperRef = quantile(grays, 0.75);
    if (paperRef < 185) continue;

    let sumR = 0;
    let sumG = 0;
    let sumB = 0;
    let paperCount = 0;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const idx = (y * size + x) * 4;
        const gv = grays[y * size + x];
        const chroma =
          Math.max(pixels[idx], pixels[idx + 1], pixels[idx + 2]) -
          Math.min(pixels[idx], pixels[idx + 1], pixels[idx + 2]);
        if (gv >= paperRef - 12 && chroma < 32) {
          sumR += pixels[idx];
          sumG += pixels[idx + 1];
          sumB += pixels[idx + 2];
          paperCount += 1;
        }
      }
    }
    if (paperCount < size * size * 0.65) continue;
    const fillR = Math.round(sumR / paperCount);
    const fillG = Math.round(sumG / paperCount);
    const fillB = Math.round(sumB / paperCount);

    let count = 0;
    const threshold = paperRef - 12;
    for (let y = 0; y < size; y += 1) {
      for (let x = 0; x < size; x += 1) {
        const dx = right ? size - 1 - x : x;
        const dy = bottom ? size - 1 - y : y;
        // Restrict to the outer corner triangle (dx + dy <= size)
        if (dx + dy > size) continue;
        const pIdx = y * size + x;
        if (grays[pIdx] >= threshold) continue;
        const idx = pIdx * 4;
        if (pixelChroma(pixels, idx) > 35) continue;
        pixels[idx] = fillR;
        pixels[idx + 1] = fillG;
        pixels[idx + 2] = fillB;
        count += 1;
      }
    }

    if (count) {
      if (!notified) {
        onChange();
        notified = true;
      }
      context.putImageData(raster, sx, sy);
      painted += count;
    }
  }
  return painted;
}

export function cleanThinEdges(surface: CanvasSurface, onChange?: () => void): number {
  const short = Math.min(surface.width, surface.height);
  let notified = false;
  const notify = () => {
    if (!notified && onChange) onChange();
    notified = true;
  };
  if (short < 64) return 0;
  const small = Math.min(8, Math.max(2, Math.round(short * 0.005)));
  const large = Math.min(16, Math.max(2, Math.round(short * 0.014)));
  const deep = Math.min(320, Math.round(short * 0.18));
  return (
    cleanThinEdgeBand(surface, notify, deep, 160, 64, false, true) +
    cleanThinEdgeBand(surface, notify, Math.min(240, Math.round(short * 0.17)), 195, 50, true) +
    cleanThinEdgeBand(surface, notify, small, 105, 70) +
    cleanThinEdgeBand(surface, notify, large, 95, 65) +
    cleanDarkBorderWedges(surface, notify) +
    cleanCornerSeams(surface, notify)
  );
}
