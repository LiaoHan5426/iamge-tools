import type { ProcessingMode } from "../../core/types.js";

export type DiagnosticLevel = "basic" | "verbose";

export interface CorrectionDiagnosticEvent {
  /** Route that emitted the event; `"client"` for routing decisions on the calling thread. */
  source: ProcessingMode | "client";
  stage: string;
  details?: unknown;
  /** Milliseconds since this file's correction started on the calling thread. */
  elapsedMs: number;
  /**
   * Thumbnail of the page right after this core pipeline step, when `snapshots` is on.
   * The `几何方案` snapshot outlines the chosen quad on the not-yet-warped page.
   */
  snapshot?: ImageData;
}

export type CorrectionDiagnosticHandler = (event: CorrectionDiagnosticEvent) => void;

export interface CorrectionDiagnosticOptions {
  /** `"basic"` (default) reports stage decisions; `"verbose"` adds every document scan candidate. */
  level?: DiagnosticLevel;
  /** Receives each event; defaults to `console.debug`. */
  onEvent?: CorrectionDiagnosticHandler;
  /**
   * Attach a thumbnail to each core pipeline step event; `true` uses a 480 px long side,
   * a number sets it (64..2048). Costs one downscale and pixel copy per step.
   */
  snapshots?: boolean | number;
}

/** `true` logs to the console, a function receives events, omitted or `false` disables reporting. */
export type CorrectionDiagnostics =
  | boolean
  | CorrectionDiagnosticHandler
  | CorrectionDiagnosticOptions;
