import { median, pixelLuminance, rgbLuminance } from "../../core/pixel.js";
import { getContext2d } from "../../core/surface.js";
import type { CanvasSurface } from "../../core/types.js";
import type { CropResult } from "../types.js";

export type PaperColorSampler = (x: number, y: number) => [number, number, number] | null;

/** Paint paper-colored frame padding into dark/missing border runs recorded by `frameBounds`. */
export function paintFramePadding(
  target: CanvasSurface,
  crop: CropResult,
  left: number,
  top: number,
  width: number,
  height: number,
): void {
  if (!crop.framePadding || !crop.framePadding.length) return;
  const context = getContext2d(target, true);
  const sx = width / crop.width;
  const sy = height / crop.height;

  for (let side = 0; side < 4; side += 1) {
    const vertical = side === 0 || side === 2;
    const reverse = side >= 2;
    const length = vertical ? target.height : target.width;
    const depth = vertical ? target.width : target.height;
    const alongScale = vertical ? sy : sx;
    const crossScale = vertical ? sx : sy;
    const alongOffset = vertical ? top : left;
    const crossOffset = vertical ? left : top;
    const limits = new Uint16Array(length);
    const colors: (number[] | undefined)[] = [];
    let maxDepth = 0;

    for (const run of crop.framePadding) {
      if (run[5] !== vertical || run[6] !== reverse) continue;
      const along = vertical ? run[1] : run[0];
      const crossCoord = vertical ? run[0] : run[1];
      const span = vertical ? run[2] : run[3];
      const from = Math.max(0, Math.floor(along * alongScale) - alongOffset);
      const end = Math.min(length, Math.floor((along + 1) * alongScale) - alongOffset);
      const inner = reverse
        ? Math.ceil(crossCoord * crossScale) - crossOffset
        : Math.floor((crossCoord + span) * crossScale) - crossOffset;
      const extent = Math.max(0, reverse ? depth - inner : inner);
      const limit = Math.min(depth - 5, extent + Math.ceil(crossScale * 3));
      if (limit <= 0) continue;
      const color = run[4].slice(4, -1).split(",").map(Number);
      for (let t = from; t < end; t += 1) {
        limits[t] = limit;
        colors[t] = color;
      }
      if (limit > maxDepth) maxDepth = limit;
    }

    if (!maxDepth) continue;

    for (let t = 1; t < length - 1; t += 1) {
      if (limits[t]) continue;
      let before = t - 1;
      let after = t + 1;
      const maxGap = Math.ceil(alongScale * 5);
      while (before >= 0 && t - before <= maxGap && !limits[before]) before -= 1;
      while (after < length && after - t <= maxGap && !limits[after]) after += 1;
      if (
        before < 0 ||
        after >= length ||
        !limits[before] ||
        !limits[after] ||
        Math.abs(limits[before] - limits[after]) > crossScale * 4
      ) {
        continue;
      }
      if (t - before > alongScale * 5 || after - t > alongScale * 5) continue;
      limits[t] = Math.min(limits[before], limits[after]);
      colors[t] = colors[before];
    }

    const band = Math.min(depth, maxDepth + 5);
    const x = vertical && reverse ? target.width - band : 0;
    const y = !vertical && reverse ? target.height - band : 0;
    const bandWidth = vertical ? band : target.width;
    const bandHeight = vertical ? target.height : band;
    const raster = context.getImageData(x, y, bandWidth, bandHeight);
    const pixels = raster.data;

    const index = (inset: number, along: number): number => {
      const crossCoord = reverse ? band - 1 - inset : inset;
      return (vertical ? along * bandWidth + crossCoord : crossCoord * bandWidth + along) * 4;
    };

    for (let along = 0; along < length; along += 1) {
      const limit = limits[along];
      const color = colors[along];
      if (!limit || !color) continue;
      const paper = rgbLuminance(color[0], color[1], color[2]);
      const threshold = Math.min(175, Math.max(95, paper - 25));
      if (pixelLuminance(pixels, index(0, along)) >= threshold) continue;
      let stop = 0;
      while (stop < limit && pixelLuminance(pixels, index(stop, along)) < threshold) stop += 1;
      if (stop + 4 >= band) continue;
      if (stop === limit) {
        let extra = 0;
        while (
          extra < 4 &&
          stop + extra < band - 4 &&
          pixelLuminance(pixels, index(stop + extra, along)) < threshold
        ) {
          extra += 1;
        }
        stop += extra;
      }
      let light = 0;
      for (let k = 0; k < 4; k += 1) {
        if (pixelLuminance(pixels, index(stop + k, along)) >= threshold) light += 1;
      }
      if (light < 3) continue;
      for (let z = 0; z < stop; z += 1) {
        const i = index(z, along);
        pixels[i] = color[0];
        pixels[i + 1] = color[1];
        pixels[i + 2] = color[2];
        pixels[i + 3] = 255;
      }
    }
    context.putImageData(raster, x, y);
  }
}

/** Sample clean paper colors along the four borders and return an extrapolating lookup. */
export function paperEdgeColors(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
): PaperColorSampler {
  const step = 16;
  const offsets = [3, 7, 13];

  const sampleEdge = (vertical: boolean, reverse: boolean): ([number, number, number] | null)[] => {
    const length = vertical ? height : width;
    const depth = vertical ? width : height;
    const colors: ([number, number, number] | null)[] = [];

    for (let position = 0; position <= length + step; position += step) {
      const red: number[] = [];
      const green: number[] = [];
      const blue: number[] = [];
      for (let delta = -16; delta <= 16; delta += 4) {
        for (let j = 0; j < offsets.length; j += 1) {
          const along = Math.max(0, Math.min(length - 1, position + delta));
          const across = reverse ? depth - 1 - offsets[j] : offsets[j];
          const i = (vertical ? along * width + across : across * width + along) * 4;
          const r = pixels[i];
          const gVal = pixels[i + 1];
          const b = pixels[i + 2];
          const edgeCross = reverse ? depth - 1 : 0;
          const border = (vertical ? along * width + edgeCross : edgeCross * width + along) * 4;
          if (
            Math.max(
              Math.abs(r - pixels[border]),
              Math.abs(gVal - pixels[border + 1]),
              Math.abs(b - pixels[border + 2]),
            ) > 28
          ) {
            continue;
          }
          if (Math.min(r, gVal, b) < 110 || Math.max(r, gVal, b) - Math.min(r, gVal, b) > 48) {
            continue;
          }
          red.push(r);
          green.push(gVal);
          blue.push(b);
        }
      }
      let color: [number, number, number] | null =
        red.length >= 14 ? [median(red), median(green), median(blue)] : null;
      if (color && color[0] < 190) {
        const low = Math.floor(red.length * 0.15);
        const high = Math.floor(red.length * 0.85);
        if (
          red[high] - red[low] > 24 ||
          green[high] - green[low] > 24 ||
          blue[high] - blue[low] > 24
        ) {
          color = null;
        }
      }
      colors.push(color);
    }

    const measured = colors.slice();
    let validCount = 0;
    for (let k = 0; k < measured.length; k += 1) {
      if (measured[k]) validCount += 1;
    }
    if (validCount < measured.length * 0.9) return measured.map(() => null);

    for (let k = 1; k < colors.length - 1; k += 1) {
      if (measured[k]) continue;
      let before = k - 1;
      let after = k + 1;
      while (before >= 0 && k - before <= 4 && !measured[before]) before -= 1;
      while (after < measured.length && after - k <= 4 && !measured[after]) after += 1;
      if (before < 0 || after >= measured.length || k - before > 4 || after - k > 4) continue;
      const first = measured[before];
      const last = measured[after];
      if (!first || !last) continue;
      if (
        Math.max(
          Math.abs(first[0] - last[0]),
          Math.abs(first[1] - last[1]),
          Math.abs(first[2] - last[2]),
        ) > 15
      ) {
        continue;
      }
      const blend = (k - before) / (after - before);
      colors[k] = [
        first[0] + (last[0] - first[0]) * blend,
        first[1] + (last[1] - first[1]) * blend,
        first[2] + (last[2] - first[2]) * blend,
      ];
    }
    return colors;
  };

  const left = sampleEdge(true, false);
  const right = sampleEdge(true, true);
  const top = sampleEdge(false, false);
  const bottom = sampleEdge(false, true);

  return (x: number, y: number): [number, number, number] | null => {
    const dx = Math.max(0, -x, x - (width - 1));
    const dy = Math.max(0, -y, y - (height - 1));
    let position = dx > dy ? y : x;
    const length = dx > dy ? height : width;
    const colors = dx > dy ? (x < 0 ? left : right) : y < 0 ? top : bottom;
    position = Math.max(0, Math.min(length - 1, position)) / step;
    const idx = Math.floor(position);
    const fraction = position - idx;
    const a = colors[idx];
    const b = colors[idx + 1];
    if (!a || !b) return a || b || null;
    return [
      a[0] + (b[0] - a[0]) * fraction,
      a[1] + (b[1] - a[1]) * fraction,
      a[2] + (b[2] - a[2]) * fraction,
    ];
  };
}
