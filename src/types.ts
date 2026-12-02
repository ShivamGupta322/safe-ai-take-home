// Shared types for the API, the cleaning step and the analysis step.

/** One row as it arrives in data/service-usage.json. Nothing is trusted yet. */
export type RawRecord = Record<string, unknown>;

/** One row after cleaning: types are guaranteed, names are normalised. */
export interface UsageRecord {
  date: string; // YYYY-MM-DD
  service: string; // lower-case, trimmed, e.g. "payments-api"
  region: string; // lower-case, trimmed, e.g. "ap-south-1"
  requests: number; // integer >= 0
  errors: number; // integer, 0 <= errors <= requests
  p95_ms: number | null; // null when the source value was missing or invalid
  cost_usd: number; // >= 0
}

/**
 * What the cleaner did to a row.
 * - "fixed": the row is kept, but a value was changed (we say how).
 * - "flagged": the row is kept as-is or with a value set to null; it is worth knowing about.
 * - "dropped": the row is excluded from every number on the page.
 */
export type IssueAction = 'fixed' | 'flagged' | 'dropped';

export interface DataIssue {
  type:
    | 'invalid-row'
    | 'name-normalised'
    | 'exact-duplicate'
    | 'conflicting-duplicate'
    | 'missing-value'
    | 'negative-value'
    | 'errors-exceed-requests'
    | 'missing-day';
  action: IssueAction;
  date?: string;
  service?: string;
  /** Index of the row in the original JSON array, so anyone can look it up. */
  sourceIndex?: number;
  detail: string;
}

export interface CleanResult {
  records: UsageRecord[];
  issues: DataIssue[];
  rawCount: number;
}
