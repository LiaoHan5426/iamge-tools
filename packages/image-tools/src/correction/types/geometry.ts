export type Point2D = [number, number];
export type RectBox = [number, number, number, number];
export type FramePaddingRun = [number, number, number, number, string, boolean, boolean];

export type OrientationStrategy = "fast" | "accurate";

export interface OrientationPrediction {
  orientation: number;
  confidence: number;
  margin: number;
  consistency: number;
  scores?: number[];
  probabilities?: number[];
  viewOrientations?: number[];
  local?: boolean;
  /** Number of agreeing text tiles when the direction came from the tile vote. */
  tiles?: number;
  earlyExit?: boolean;
}

export interface ScannerLine {
  a: Point2D;
  b: Point2D;
  m: number;
  b0: number;
  vertical: boolean;
  paper: boolean;
  sign?: number;
  support?: number;
  density?: number;
  text?: boolean;
  weight: number;
  span?: [number, number];
}

export interface CandidateQuality {
  cluster: number;
  colored: number;
  retain: number;
  residual: number;
  parallel: number;
  baseline: number;
  lost: number;
  blank: number;
  scale: number;
  stretch: number;
}

export interface DocumentCandidate {
  name: string;
  p: Point2D[];
  paper?: boolean;
  neural?: boolean;
  neuralConfidence?: number;
  geometricEdge?: number;
  edge?: number;
  score?: number;
  rejected?: string;
  q?: CandidateQuality;
}

export interface DocumentScanDiagnostic {
  w: number;
  h: number;
  lines: ScannerLine[];
  counts: string;
  families: string;
  ranked: DocumentCandidate[];
  best: DocumentCandidate;
  ms: number;
  reason: string;
}

export interface CropResult {
  box: RectBox;
  width: number;
  height: number;
  kind: string;
  framePadding?: FramePaddingRun[];
}
