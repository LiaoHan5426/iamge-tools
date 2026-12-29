/** Clamp `value` to `[min, max]`. */
export function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Clamp and truncate `value` to an unsigned 8-bit integer `[0, 255]`. */
export function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return value | 0;
}

/** Round `value` to `digits` decimal places (defaults to 2). */
export function roundTo(value: number, digits = 2): number {
  const factor = Math.pow(10, digits);
  return Math.round(value * factor) / factor;
}

/** Round `value` to 2 decimal places. */
export function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Fast integer approximation of Rec.601 luminance (`0..255`). */
export function rgbLuminance(r: number, g: number, b: number): number {
  return (r * 77 + g * 150 + b * 29) >> 8;
}

/** Rec.601 luminance of the RGBA pixel starting at `byteOffset`. */
export function pixelLuminance(pixels: ArrayLike<number>, byteOffset: number): number {
  return (
    (pixels[byteOffset] * 77 + pixels[byteOffset + 1] * 150 + pixels[byteOffset + 2] * 29) >> 8
  );
}

/** RGB channel spread (`max(R,G,B) - min(R,G,B)`) of the pixel at `byteOffset`. */
export function pixelChroma(pixels: ArrayLike<number>, byteOffset: number): number {
  const r = pixels[byteOffset];
  const g = pixels[byteOffset + 1];
  const b = pixels[byteOffset + 2];
  return Math.max(r, g, b) - Math.min(r, g, b);
}

/** Convert an RGBA buffer of `pixelCount` pixels into a compact grayscale `Uint8Array`. */
export function toGrayscaleBuffer(rgba: ArrayLike<number>, pixelCount: number): Uint8Array {
  const gray = new Uint8Array(pixelCount);
  for (let i = 0; i < pixelCount; i += 1) {
    const j = i * 4;
    gray[i] = (rgba[j] * 77 + rgba[j + 1] * 150 + rgba[j + 2] * 29) >> 8;
  }
  return gray;
}

/** Sorts `values` in place and returns its upper median. */
export function median(values: number[]): number {
  values.sort((a, b) => a - b);
  return values[values.length >> 1];
}

/** Return the `q`-quantile (`0..1`) of `values` without mutating the input array. */
export function quantile(values: ArrayLike<number>, q: number): number {
  const n = values.length;
  if (n === 0) return 0;
  const buf = new Float64Array(values);
  const target = Math.min(n - 1, Math.max(0, Math.floor(n * q)));
  let left = 0;
  let right = n - 1;
  while (left < right) {
    const pivot = buf[(left + right) >> 1];
    let i = left;
    let j = right;
    while (i <= j) {
      while (buf[i] < pivot) i += 1;
      while (buf[j] > pivot) j -= 1;
      if (i <= j) {
        const tmp = buf[i];
        buf[i] = buf[j];
        buf[j] = tmp;
        i += 1;
        j -= 1;
      }
    }
    if (j < target) left = i;
    if (target < i) right = j;
  }
  return buf[target];
}

/**
 * Compute the trimmed mean RGB (middle 50% sorted by luminance) from a non-empty list
 * of RGBA byte offsets, reducing single-pixel noise streaks when filling edges.
 */
export function trimmedMeanRgb(
  pixels: ArrayLike<number>,
  byteOffsets: number[],
): [number, number, number] {
  byteOffsets.sort((a, b) => pixelLuminance(pixels, a) - pixelLuminance(pixels, b));
  const lo = Math.floor(byteOffsets.length * 0.25);
  const hi = Math.max(lo + 1, Math.ceil(byteOffsets.length * 0.75));
  let sr = 0;
  let sg = 0;
  let sb = 0;
  for (let k = lo; k < hi; k += 1) {
    const i = byteOffsets[k];
    sr += pixels[i];
    sg += pixels[i + 1];
    sb += pixels[i + 2];
  }
  const span = hi - lo;
  return [Math.round(sr / span), Math.round(sg / span), Math.round(sb / span)];
}
