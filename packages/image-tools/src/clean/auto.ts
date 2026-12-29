import { resolveAutoParams, type DocumentImageStats } from "../core/image-stats.js";
import type { CleanOptions, CleanParams, ResolvedCleanParams } from "./types.js";

/** Used when `auto: false`, and for fields the caller left out of an explicitly disabled step. */
export const CLEAN_DEFAULTS: CleanParams = {
  normalizeBackground: true,
  backgroundStrength: 0.7,
  removeStains: true,
  stainSensitivity: 0.5,
  maxStainSize: 18,
  denoise: 0.25,
};

const clamp = (value: number, min: number, max: number): number =>
  Math.max(min, Math.min(max, value));
const round2 = (value: number): number => Math.round(value * 100) / 100;

/** Below this the paper is already evenly lit, white and untinted. */
const BACKGROUND_NEED_MIN = 0.25;

export function estimateCleanParams(stats: DocumentImageStats): CleanParams {
  // Each term reaches 1 at a clearly visible defect: a 40-level shadow gradient,
  // a 30-level colour cast, or paper 60 levels below white.
  const need = Math.max(stats.unevenness / 40, stats.paperTint / 30, (240 - stats.paperLevel) / 60);
  let backgroundStrength =
    need < BACKGROUND_NEED_MIN ? 0 : clamp(0.4 + 0.5 * Math.min(1, need), 0.4, 0.9);
  // Pages dominated by photos or solid fills are not "paper with ink"; divide gently.
  if (stats.inkCoverage > 0.3) backgroundStrength *= 0.6;

  const hasText = stats.contrast >= 20 && stats.inkCoverage >= 0.002;
  // Faint text sits close to paper brightness, exactly where a sensitive detector would erase it.
  let stainSensitivity = hasText && stats.contrast < 90 ? 0.3 : 0.45;
  if (stats.speckRatio > 0.05) stainSensitivity += 0.3;
  else if (stats.speckRatio > 0.02) stainSensitivity += 0.2;

  // Periods, decimal points and i-dots are isolated dots about one stroke wide; staying below
  // that keeps them safe. Pages without text have no such dots to protect.
  const maxStainSize = stats.strokeWidth
    ? Math.max(1, Math.floor(stats.strokeWidth * 0.75))
    : clamp(Math.round(Math.min(stats.width, stats.height) * 0.006), 4, 24);

  return {
    normalizeBackground: backgroundStrength > 0,
    backgroundStrength: round2(backgroundStrength),
    removeStains: true,
    stainSensitivity: round2(clamp(stainSensitivity, 0.2, 0.75)),
    maxStainSize,
    denoise: stats.noise < 1.2 ? 0 : round2(clamp((stats.noise - 1.2) / 5, 0.1, 0.6)),
  };
}

export function resolveCleanParams(
  options: CleanOptions,
  measure: () => DocumentImageStats,
): ResolvedCleanParams {
  const unused: (keyof CleanParams)[] = [];
  if (options.normalizeBackground === false) unused.push("backgroundStrength");
  if (options.removeStains === false) unused.push("stainSensitivity", "maxStainSize", "denoise");
  const resolved = resolveAutoParams(CLEAN_DEFAULTS, options, estimateCleanParams, measure, unused);
  // An explicit request to flatten the background must not resolve to a no-op strength.
  if (options.normalizeBackground === true && resolved.params.backgroundStrength === 0) {
    resolved.params.backgroundStrength = 0.4;
  }
  return resolved;
}
