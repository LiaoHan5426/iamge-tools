import type { CV as OpenCv } from "@techstark/opencv-js";
import { getContext2d } from "../core/surface.js";
import type { CanvasSurface } from "../core/types.js";

export interface StainCleanParams {
  sensitivity: number;
  maxStainSize: number;
  denoise: number;
}

export interface StainCleanOutput {
  backend: "opencv" | "js";
  stainsCleaned: number;
}

function clampByte(value: number): number {
  if (value <= 0) return 0;
  if (value >= 255) return 255;
  return value | 0;
}

/**
 * Clean isolated dust specks, scanner dots, and small neutral stains on light paper
 * while protecting text strokes, table lines, and colored stamps/signatures.
 */
export function removeStainsAndSpecks(
  surface: CanvasSurface,
  params: StainCleanParams,
  cv?: OpenCv | null,
): StainCleanOutput {
  const sensitivity = Math.max(0, Math.min(1, params.sensitivity));
  const denoise = Math.max(0, Math.min(1, params.denoise));
  const maxStainSize = Math.max(1, Math.min(40, Math.round(params.maxStainSize)));
  if (sensitivity <= 0.001 && denoise <= 0.001) {
    return { backend: cv ? "opencv" : "js", stainsCleaned: 0 };
  }

  const ctx = getContext2d(surface, true);
  const { width, height } = surface;
  if (width < 24 || height < 24) {
    return { backend: cv ? "opencv" : "js", stainsCleaned: 0 };
  }

  const imageData = ctx.getImageData(0, 0, width, height);
  const data = imageData.data;
  let backend: "opencv" | "js" = "js";

  // Stage 1: Optional light dust denoise (OpenCV medianBlur preserves sharp edges).
  if (denoise > 0.05 && cv && typeof cv.medianBlur === "function") {
    const src = cv.matFromImageData(imageData);
    const med = new cv.Mat();
    try {
      cv.medianBlur(src, med, 3);
      const medData = med.data;
      const blend = Math.min(0.85, denoise);
      const inv = 1 - blend;
      for (let i = 0; i < data.length; i += 4) {
        // Apply median smoothing primarily on light/neutral pixels so sharp dark text stays crisp.
        const lum = (data[i] * 77 + data[i + 1] * 150 + data[i + 2] * 29) >> 8;
        const medLum = (medData[i] * 77 + medData[i + 1] * 150 + medData[i + 2] * 29) >> 8;
        if (medLum - lum >= 18) {
          data[i] = clampByte(data[i] * inv + medData[i] * blend);
          data[i + 1] = clampByte(data[i + 1] * inv + medData[i + 1] * blend);
          data[i + 2] = clampByte(data[i + 2] * inv + medData[i + 2] * blend);
        }
      }
      backend = "opencv";
    } finally {
      src.delete();
      med.delete();
    }
  }

  if (sensitivity <= 0.001) {
    ctx.putImageData(imageData, 0, 0);
    return { backend, stainsCleaned: 0 };
  }

  // Stage 2: Detect isolated dark/smudge components surrounded by clean paper.
  const total = width * height;
  const gray = new Uint8Array(total);
  for (let i = 0; i < total; i += 1) {
    const j = i * 4;
    gray[i] = (data[j] * 77 + data[j + 1] * 150 + data[j + 2] * 29) >> 8;
  }

  // Estimate local paper reference using a coarse tile 75th-percentile / high-brightness map.
  const tileSize = Math.max(16, maxStainSize * 2);
  const nx = Math.ceil(width / tileSize);
  const ny = Math.ceil(height / tileSize);
  const tilePaper = new Uint8Array(nx * ny);
  const tileChroma = new Uint8Array(nx * ny);
  for (let ty = 0; ty < ny; ty += 1) {
    const y0 = ty * tileSize;
    const y1 = Math.min(height, y0 + tileSize);
    for (let tx = 0; tx < nx; tx += 1) {
      const x0 = tx * tileSize;
      const x1 = Math.min(width, x0 + tileSize);
      const samples: number[] = [];
      const chromas: number[] = [];
      for (let y = y0; y < y1; y += 3) {
        for (let x = x0; x < x1; x += 3) {
          const idx = y * width + x;
          const j = idx * 4;
          samples.push(gray[idx]);
          chromas.push(Math.max(data[j], data[j + 1], data[j + 2]) - Math.min(data[j], data[j + 1], data[j + 2]));
        }
      }
      samples.sort((a, b) => a - b);
      chromas.sort((a, b) => a - b);
      tilePaper[ty * nx + tx] = samples.length ? samples[Math.floor(samples.length * 0.8)] : 240;
      tileChroma[ty * nx + tx] = chromas.length ? chromas[chromas.length >> 1] : 0;
    }
  }

  const deltaThreshold = Math.round(38 - sensitivity * 22); // 38 (conservative) -> 16 (sensitive)
  const mask = new Uint8Array(total);
  for (let y = 2; y < height - 2; y += 1) {
    const ty = Math.floor(y / tileSize);
    for (let x = 2; x < width - 2; x += 1) {
      const idx = y * width + x;
      const tileIdx = ty * nx + Math.floor(x / tileSize);
      const ref = tilePaper[tileIdx];
      if (ref < 155) continue;
      if (ref - gray[idx] < deltaThreshold) continue;
      // Protect colored stamps / red seals / blue ink relative to local paper tint
      const j = idx * 4;
      const r = data[j];
      const gVal = data[j + 1];
      const b = data[j + 2];
      const chroma = Math.max(r, gVal, b) - Math.min(r, gVal, b);
      if (chroma > Math.max(35, tileChroma[tileIdx] + 35)) continue;
      mask[idx] = 1;
    }
  }

  const queue = new Int32Array(Math.min(total, 65536));
  const stainPixels: number[] = [];
  const inpaintMask = cv && typeof cv.inpaint === "function" ? new Uint8Array(total) : null;
  let stainsCleaned = 0;

  for (let i = 0; i < total; i += 1) {
    if (mask[i] !== 1) continue;
    let head = 0;
    let tail = 1;
    let x0 = width;
    let x1 = 0;
    let y0 = height;
    let y1 = 0;
    let overflow = false;
    queue[0] = i;
    mask[i] = 2;

    while (head < tail) {
      const curr = queue[head];
      head += 1;
      const y = (curr / width) | 0;
      const x = curr - y * width;
      if (x < x0) x0 = x;
      if (x > x1) x1 = x;
      if (y < y0) y0 = y;
      if (y > y1) y1 = y;

      const neighbors = [curr - 1, curr + 1, curr - width, curr + width];
      for (let k = 0; k < 4; k += 1) {
        const n = neighbors[k];
        if (n < 0 || n >= total || mask[n] !== 1) continue;
        mask[n] = 2;
        if (tail < queue.length) {
          queue[tail] = n;
          tail += 1;
        } else {
          overflow = true;
        }
      }
    }

    if (overflow) continue;
    const bw = x1 - x0 + 1;
    const bh = y1 - y0 + 1;
    if (bw > maxStainSize || bh > maxStainSize) continue;
    const maxArea = Math.round(maxStainSize * maxStainSize * 0.65);
    if (tail > maxArea) continue;

    // Text protection: verify an outer isolation ring around the candidate is mostly clean paper
    // (real characters sit next to neighboring characters within 4-10px; isolated specks/stains do not).
    const pad = Math.max(3, Math.min(7, Math.round(Math.max(bw, bh) * 0.5)));
    const rx0 = Math.max(0, x0 - pad);
    const rx1 = Math.min(width - 1, x1 + pad);
    const ry0 = Math.max(0, y0 - pad);
    const ry1 = Math.min(height - 1, y1 + pad);
    const tileIdx =
      Math.floor(((y0 + y1) >> 1) / tileSize) * nx + Math.floor(((x0 + x1) >> 1) / tileSize);
    const localRef = tilePaper[tileIdx];
    const localChromaLimit = Math.max(65, tileChroma[tileIdx] + 45);
    let ringTotal = 0;
    let ringClean = 0;
    let sumR = 0;
    let sumG = 0;
    let sumB = 0;

    for (let y = ry0; y <= ry1; y += 1) {
      for (let x = rx0; x <= rx1; x += 1) {
        if (x >= x0 - 1 && x <= x1 + 1 && y >= y0 - 1 && y <= y1 + 1) continue;
        const idx = y * width + x;
        ringTotal += 1;
        if (gray[idx] >= localRef - Math.max(12, deltaThreshold * 0.6)) {
          ringClean += 1;
          const j = idx * 4;
          sumR += data[j];
          sumG += data[j + 1];
          sumB += data[j + 2];
        }
      }
    }

    // Small dust (<= 5px) needs >= 82% clean ring; larger smudges need >= 92% clean ring.
    const requiredCleanRatio = Math.max(bw, bh) <= 5 ? 0.82 : 0.92;
    if (ringTotal === 0 || ringClean / ringTotal < requiredCleanRatio) continue;

    stainsCleaned += 1;
    const fillR = Math.round(sumR / ringClean);
    const fillG = Math.round(sumG / ringClean);
    const fillB = Math.round(sumB / ringClean);

    // Dilate the accepted stain mask by 1-2px to cover anti-aliased transition edges,
    // preventing Telea inpaint or flat fill from sampling/leaving a dark halo ring.
    const haloRadius = Math.max(bw, bh) >= 5 ? 2 : 1;
    const dilated = new Set<number>();
    for (let k = 0; k < tail; k += 1) {
      const idx = queue[k];
      dilated.add(idx);
      const cy = (idx / width) | 0;
      const cx = idx - cy * width;
      for (let dy = -haloRadius; dy <= haloRadius; dy += 1) {
        const ny = cy + dy;
        if (ny < 0 || ny >= height) continue;
        for (let dx = -haloRadius; dx <= haloRadius; dx += 1) {
          if (dx * dx + dy * dy > haloRadius * haloRadius + 1) continue;
          const nx = cx + dx;
          if (nx < 0 || nx >= width) continue;
          const nIdx = ny * width + nx;
          if (dilated.has(nIdx)) continue;
          // Only protect strongly chromatic stamps/ink; warm tinted paper can have chroma ~30-45.
          const nj = nIdx * 4;
          const nr = data[nj];
          const ng = data[nj + 1];
          const nb = data[nj + 2];
          if (Math.max(nr, ng, nb) - Math.min(nr, ng, nb) > localChromaLimit) continue;
          dilated.add(nIdx);
        }
      }
    }

    for (const idx of dilated) {
      if (inpaintMask) {
        inpaintMask[idx] = 255;
        stainPixels.push(idx);
      } else {
        const j = idx * 4;
        data[j] = fillR;
        data[j + 1] = fillG;
        data[j + 2] = fillB;
      }
    }
  }

  // If OpenCV `inpaint` is available and we found stains, perform smooth Telea inpainting!
  if (stainsCleaned > 0 && inpaintMask && cv && typeof cv.inpaint === "function") {
    const rgba = cv.matFromImageData(imageData);
    const rgb = new cv.Mat();
    const dstRgb = new cv.Mat();
    const outRgba = new cv.Mat();
    const maskMat = cv.matFromArray(height, width, cv.CV_8UC1, inpaintMask);
    try {
      cv.cvtColor(rgba, rgb, cv.COLOR_RGBA2RGB);
      const flags = typeof cv.INPAINT_TELEA === "number" ? cv.INPAINT_TELEA : 1;
      cv.inpaint(
        rgb,
        maskMat,
        dstRgb,
        Math.max(2, Math.min(5, Math.round(maxStainSize / 4))),
        flags,
      );
      cv.cvtColor(dstRgb, outRgba, cv.COLOR_RGB2RGBA);
      data.set(outRgba.data);
      backend = "opencv";
    } catch {
      // Fallback: fill masked pixels with local clean paper color if inpaint throws.
      for (const idx of stainPixels) {
        const ty = Math.floor(((idx / width) | 0) / tileSize);
        const tx = Math.floor((idx % width) / tileSize);
        const paper = tilePaper[ty * nx + tx];
        const j = idx * 4;
        data[j] = paper;
        data[j + 1] = paper;
        data[j + 2] = paper;
      }
    } finally {
      rgba.delete();
      rgb.delete();
      dstRgb.delete();
      outRgba.delete();
      maskMat.delete();
    }
  }

  ctx.putImageData(imageData, 0, 0);
  return { backend, stainsCleaned };
}
