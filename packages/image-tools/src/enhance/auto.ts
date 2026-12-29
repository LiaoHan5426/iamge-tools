import { resolveAutoParams, type DocumentImageStats } from "../core/image-stats.js";
import type { EnhanceOptions, EnhanceParams, ResolvedEnhanceParams } from "./types.js";

/** Used when `auto: false`, and for fields the caller left out of an explicitly disabled step. */
export const ENHANCE_DEFAULTS: EnhanceParams = {
  sharpen: 0.65,
  radius: 1.5,
  threshold: 4,
  contrast: 0.35,
  clahe: true,
};

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));
const round2 = (value: number): number => Math.round(value * 100) / 100;

export function estimateEnhanceParams(stats: DocumentImageStats): EnhanceParams {
  const hasText = stats.contrast >= 20 && stats.inkCoverage >= 0.002;

  // Black-on-white (contrast ~180+) needs almost nothing; faint print (~60) needs a strong lift.
  const contrast = hasText ? clamp((180 - stats.contrast) / 120, 0.1, 0.9) : 0.2;
  const clahe = stats.unevenness > 12 || (hasText && stats.contrast < 110);

  // Blur is relative to the stroke: a 3 px edge is crisp on a 6 px stroke but mush on a 2 px one.
  // Below 0.4 strokes per edge text looks sharp; at 1.2 the edge is wider than the stroke itself.
  const edgeWidth = 1 / Math.max(0.1, stats.sharpness);
  const blur =
    hasText && stats.strokeWidth
      ? clamp((edgeWidth / Math.max(2, stats.strokeWidth) - 0.4) / 0.8, 0, 1)
      : 0.3;
  // Unsharp masking amplifies noise as much as detail, so back off on grainy images.
  const noiseDamping = clamp(1 - (stats.noise - 1.5) / 6, 0.35, 1);
  const sharpen = (0.2 + 0.8 * blur) * noiseDamping;

  // The halo should match the stroke: thin strokes need a tight radius, blurred ones a wider one.
  const strokeRadius = stats.strokeWidth ? 0.5 + stats.strokeWidth * 0.3 : 1.2;
  const radius = clamp(strokeRadius * (blur > 0.6 ? 1.3 : 1), 0.8, 3);

  return {
    sharpen: round2(sharpen),
    radius: round2(radius),
    threshold: Math.round(clamp(2 + stats.noise * 1.8, 2, 18)),
    contrast: round2(contrast),
    clahe,
  };
}

export function resolveEnhanceParams(
  options: EnhanceOptions,
  measure: () => DocumentImageStats,
): ResolvedEnhanceParams {
  const unused: (keyof EnhanceParams)[] = [];
  if (options.sharpen === 0) unused.push("radius", "threshold");
  if (options.contrast === 0) unused.push("clahe");
  return resolveAutoParams(ENHANCE_DEFAULTS, options, estimateEnhanceParams, measure, unused);
}
