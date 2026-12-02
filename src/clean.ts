// Turns the raw JSON rows into trustworthy UsageRecords and records every decision.
//
// Rules (also listed in README.md, "Data issues"):
//  1. Row shape: a row needs a valid date, a service, a region, and whole-number
//     requests/errors and a cost. If not, the row is dropped.
//  2. Names: service and region are trimmed and lower-cased ("Payments-API" -> "payments-api").
//  3. Missing p95_ms: the row is kept and p95_ms becomes null, so it is left out of latency
//     averages but still counts for requests, errors and cost.
//  4. Negative cost: treated as a sign error and made positive (the size matches normal days).
//     Negative requests/errors cannot be repaired, so those rows are dropped.
//  5. errors > requests is impossible, so the row is dropped.
//  6. Duplicates (same service + date): identical copies are dropped. If the copies disagree,
//     we keep the one closest to that service's usual request volume and drop the other.
//  7. Missing days: reported, never invented. Charts show a gap.

import type { CleanResult, DataIssue, RawRecord, UsageRecord } from './types.js';

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Accepts a number or a numeric string. Anything else becomes null. */
function toNumber(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function isValidDate(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return false;
  const d = new Date(value + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

function normaliseName(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const name = value.trim().toLowerCase();
  return name === '' ? null : name;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** All dates from `from` to `to` inclusive, as YYYY-MM-DD strings. */
export function dateRange(from: string, to: string): string[] {
  const out: string[] = [];
  const d = new Date(from + 'T00:00:00Z');
  const end = new Date(to + 'T00:00:00Z');
  while (d <= end) {
    out.push(d.toISOString().slice(0, 10));
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return out;
}

function sameValues(a: UsageRecord, b: UsageRecord): boolean {
  return (
    a.region === b.region &&
    a.requests === b.requests &&
    a.errors === b.errors &&
    a.p95_ms === b.p95_ms &&
    a.cost_usd === b.cost_usd
  );
}

/** Steps 1-5: check and repair one row. Returns null when the row has to be dropped. */
function cleanRow(raw: RawRecord, index: number, issues: DataIssue[]): UsageRecord | null {
  const drop = (detail: string, type: DataIssue['type'] = 'invalid-row') => {
    issues.push({
      type,
      action: 'dropped',
      sourceIndex: index,
      date: typeof raw.date === 'string' ? raw.date : undefined,
      service: typeof raw.service === 'string' ? raw.service : undefined,
      detail,
    });
    return null;
  };

  if (!isValidDate(raw.date)) return drop(`Invalid date: ${JSON.stringify(raw.date)}`);
  const service = normaliseName(raw.service);
  const region = normaliseName(raw.region);
  if (!service) return drop('Missing service name');
  if (!region) return drop('Missing region');

  const requests = toNumber(raw.requests);
  const errors = toNumber(raw.errors);
  const cost = toNumber(raw.cost_usd);
  if (requests === null || !Number.isInteger(requests)) return drop(`Invalid requests: ${JSON.stringify(raw.requests)}`);
  if (errors === null || !Number.isInteger(errors)) return drop(`Invalid errors: ${JSON.stringify(raw.errors)}`);
  if (cost === null) return drop(`Invalid cost_usd: ${JSON.stringify(raw.cost_usd)}`);
  if (requests < 0 || errors < 0) {
    return drop(`Negative count (requests=${requests}, errors=${errors})`, 'negative-value');
  }
  if (errors > requests) {
    return drop(`errors (${errors}) > requests (${requests}), which is impossible`, 'errors-exceed-requests');
  }

  const base = { date: raw.date, service, sourceIndex: index };

  if (service !== raw.service || region !== raw.region) {
    issues.push({
      ...base,
      type: 'name-normalised',
      action: 'fixed',
      detail: `Name normalised: "${String(raw.service)}" / "${String(raw.region)}" -> "${service}" / "${region}"`,
    });
  }

  let costUsd = cost;
  if (cost < 0) {
    costUsd = Math.abs(cost);
    issues.push({
      ...base,
      type: 'negative-value',
      action: 'fixed',
      detail: `cost_usd was ${cost}; treated as a sign error and set to ${costUsd}`,
    });
  }

  let p95: number | null = toNumber(raw.p95_ms);
  if (p95 === null || p95 <= 0) {
    issues.push({
      ...base,
      type: 'missing-value',
      action: 'flagged',
      detail: `p95_ms was ${JSON.stringify(raw.p95_ms)}; kept the row, left out of latency figures`,
    });
    p95 = null;
  }

  return { date: raw.date, service, region, requests, errors, p95_ms: p95, cost_usd: costUsd };
}

export function cleanRecords(raw: unknown): CleanResult {
  if (!Array.isArray(raw)) throw new Error('Expected the dataset to be a JSON array');
  const issues: DataIssue[] = [];

  // Steps 1-5, row by row. Keep the source index for traceability.
  const rows: { rec: UsageRecord; index: number }[] = [];
  raw.forEach((item, index) => {
    if (item === null || typeof item !== 'object' || Array.isArray(item)) {
      issues.push({ type: 'invalid-row', action: 'dropped', sourceIndex: index, detail: 'Row is not an object' });
      return;
    }
    const rec = cleanRow(item as RawRecord, index, issues);
    if (rec) rows.push({ rec, index });
  });

  // Step 6: group by service + date to find duplicates.
  const groups = new Map<string, { rec: UsageRecord; index: number }[]>();
  for (const row of rows) {
    const key = `${row.rec.service}|${row.rec.date}`;
    const list = groups.get(key) ?? [];
    list.push(row);
    groups.set(key, list);
  }

  // A service's "usual" request volume, from days that have exactly one row.
  const typicalRequests = new Map<string, number>();
  const singles = new Map<string, number[]>();
  for (const list of groups.values()) {
    if (list.length !== 1) continue;
    const { service, requests } = list[0].rec;
    singles.set(service, [...(singles.get(service) ?? []), requests]);
  }
  for (const [service, values] of singles) typicalRequests.set(service, median(values));

  const kept: UsageRecord[] = [];
  const conflictDrops: { rec: UsageRecord; index: number; issue: DataIssue }[] = [];

  for (const list of groups.values()) {
    const first = list[0];
    if (list.length === 1) {
      kept.push(first.rec);
      continue;
    }
    // Keep the copy whose request volume is closest to the service's usual volume.
    const typical = typicalRequests.get(first.rec.service) ?? first.rec.requests;
    const distance = (r: UsageRecord) => Math.abs(Math.log((r.requests + 1) / (typical + 1)));
    const best = list.reduce((a, b) => (distance(b.rec) < distance(a.rec) ? b : a));
    kept.push(best.rec);

    for (const other of list) {
      if (other === best) continue;
      if (sameValues(other.rec, best.rec)) {
        issues.push({
          type: 'exact-duplicate',
          action: 'dropped',
          date: other.rec.date,
          service: other.rec.service,
          sourceIndex: other.index,
          detail: `Exact copy of row ${best.index}; counted once`,
        });
      } else {
        const issue: DataIssue = {
          type: 'conflicting-duplicate',
          action: 'dropped',
          date: other.rec.date,
          service: other.rec.service,
          sourceIndex: other.index,
          detail:
            `Second "${other.rec.service}" row for ${other.rec.date} with different values ` +
            `(requests ${other.rec.requests} vs usual ~${Math.round(typical)}). ` +
            `Kept row ${best.index}, which matches the service's normal volume.`,
        };
        issues.push(issue);
        conflictDrops.push({ ...other, issue });
      }
    }
  }

  // Step 7: missing days per service, across the whole date span of the data.
  kept.sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));
  const missing: { service: string; date: string }[] = [];
  if (kept.length > 0) {
    const allDates = dateRange(kept[0].date, kept[kept.length - 1].date);
    const services = [...new Set(kept.map((r) => r.service))].sort();
    const present = new Set(kept.map((r) => `${r.service}|${r.date}`));
    for (const service of services) {
      for (const date of allDates) {
        if (!present.has(`${service}|${date}`)) missing.push({ service, date });
      }
    }
  }

  for (const gap of missing) {
    // If a dropped conflicting row looks like this service's data, say so. We still do not
    // move it: the label in the source is wrong, and we cannot confirm which label is right.
    const typical = typicalRequests.get(gap.service);
    const lookalike = conflictDrops.find(
      (d) => d.rec.date === gap.date && typical !== undefined && Math.abs(d.rec.requests / typical - 1) < 0.25,
    );
    let detail = `No row for ${gap.service} on ${gap.date}; left as a gap (not filled in)`;
    if (lookalike) {
      detail += `. Dropped row ${lookalike.index} has volumes that match ${gap.service}, so it is probably this day mislabelled.`;
      lookalike.issue.detail += ` Its values look like ${gap.service}, which has no row that day: probably a mislabelled row.`;
    }
    issues.push({ type: 'missing-day', action: 'flagged', service: gap.service, date: gap.date, detail });
  }

  return { records: kept, issues, rawCount: raw.length };
}
