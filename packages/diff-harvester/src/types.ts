export interface HarvestRequest {
  workspacePath: string;
  filePath: string;
  rawDiff?: string;
  commitOrTurnRef?: string;
  fileContent?: string;
  multiFile?: boolean;
}

export type RiskCategory =
  | 'skip'
  | 'async_concurrency'
  | 'data_io_auth'
  | 'branching_error'
  | 'signature_multifile';

export interface RiskFactor {
  category: RiskCategory;
  points: number;
  reason: string;
}

export interface RedactionReport {
  redactedCount: number;
  categories: string[];
  skippedEnvFile: boolean;
}

export interface DiffLine {
  lineNumber: number;
  content: string;
}

export interface HarvestedHunk {
  workspacePath: string;
  filePath: string;
  language: string;
  commitOrTurnRef: string;
  symbolName?: string;
  startLine: number;
  lines: string[];
  highlightedLines: number[];
  addedLines: DiffLine[];
  removedLines: DiffLine[];
  rawDiff: string;
  riskScore: number;
  riskFactors: RiskFactor[];
  skipped: boolean;
  skipReason?: string;
  redaction: RedactionReport;
}
