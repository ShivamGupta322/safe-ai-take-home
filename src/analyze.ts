// Turns cleaned records into the numbers the page shows.
// Everything here is a plain function of (records, filters), so it is easy to test.

import { dateRange } from './clean.js';
import type { UsageRecord } from './types.js';

export interface Filters {
  service?: string; // one service name, or undefined for all
  from?: string; // YYYY-MM-DD, inclusive
  to?: string; // YYYY-MM-DD, inclusive
}

// "Worsening" rules. A service is flagged when, in the most recent window vs the window before:
//  - its error rate rose by at least 50% AND by at least 0.1 percentage points, or
//  - its average p95 latency rose by at least 25% AND by at least 20 ms.
// The absolute minimums stop tiny services with noisy numbers from being flagged.
export const RULES = {
  maxWindowDays: 7,
  errorRateRatio: 1.5,
  errorRateMinIncrease: 0.001, // 0.1 percentage points, as a fraction
  p95Ratio: 1.25,
  p95MinIncreaseMs: 20,
};

export interface WindowStats {
  requests: number;
  errors: number;
  errorRate: number | null;
  p95Avg: number | null;
  costPerDay: number | null;
}

export interface ServiceSummary {
  service: string;
  region: string;
  days: number; // days with data in the selected range
  requests: number;
  errors: number;
  errorRate: number | null;
  costUsd: number;
  p95Avg: number | null;
  recent: WindowStats | null;
  prior: WindowStats | null;
  status: 'worsening' | 'ok' | 'not-enough-data';
  reasons: string[];
}

export interface Summary {
  filters: { service: string | null; from: string; to: string; days: number };
  totals: { requests: number; errors: number; errorRate: number | null; costUsd: number; costPerMillion: number | null };
  window: { days: number; recentFrom: string; recentTo: string; priorFrom: string; priorTo: string } | null;
  overall: { recent: WindowStats; prior: WindowStats } | null;
  services: ServiceSummary[];
  worsening: { service: string; reasons: string[] }[];
  daily: { dates: string[]; series: Record<string, { errorRatePct: (number | null)[]; p95: (number | null)[]; costUsd: (number | null)[] }> };
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const round = (x: number, dp: number) => Math.round(x * 10 ** dp) / 10 ** dp;

/** Totals for a set of rows. Error rate is weighted by requests (total errors / total requests). */
export function windowStats(rows: UsageRecord[], days: number): WindowStats {
  const requests = sum(rows.map((r) => r.requests));
  const errors = sum(rows.map((r) => r.errors));
  const p95s = rows.map((r) => r.p95_ms).filter((v): v is number => v !== null);
  return {
    requests,
    errors,
    errorRate: requests > 0 ? errors / requests : null,
    p95Avg: p95s.length ? sum(p95s) / p95s.length : null,
    costPerDay: days > 0 && rows.length ? sum(rows.map((r) => r.cost_usd)) / days : null,
  };
}

/** Why a service counts as worsening (empty list = it does not). */
export function worseningReasons(recent: WindowStats, prior: WindowStats): string[] {
  const reasons: string[] = [];
  if (recent.errorRate !== null && prior.errorRate !== null && prior.errorRate > 0) {
    const ratio = recent.errorRate / prior.errorRate;
    if (ratio >= RULES.errorRateRatio && recent.errorRate - prior.errorRate >= RULES.errorRateMinIncrease) {
      reasons.push(
        `Error rate ${(prior.errorRate * 100).toFixed(2)}% → ${(recent.errorRate * 100).toFixed(2)}% (×${ratio.toFixed(1)})`,
      );
    }
  }
  if (recent.p95Avg !== null && prior.p95Avg !== null && prior.p95Avg > 0) {
    const ratio = recent.p95Avg / prior.p95Avg;
    if (ratio >= RULES.p95Ratio && recent.p95Avg - prior.p95Avg >= RULES.p95MinIncreaseMs) {
      reasons.push(`p95 latency ${Math.round(prior.p95Avg)} ms → ${Math.round(recent.p95Avg)} ms (×${ratio.toFixed(1)})`);
    }
  }
  return reasons;
}

/** The two comparison windows at the end of the range: last N days vs the N days before. */
export function comparisonWindows(dates: string[]) {
  const days = Math.min(RULES.maxWindowDays, Math.floor(dates.length / 2));
  if (days < 2) return null;
  const recentDates = dates.slice(-days);
  const priorDates = dates.slice(-2 * days, -days);
  return { days, recentDates, priorDates };
}

export function summarize(all: UsageRecord[], filters: Filters = {}): Summary {
  const minDate = all.reduce((m, r) => (r.date < m ? r.date : m), all[0]?.date ?? '');
  const maxDate = all.reduce((m, r) => (r.date > m ? r.date : m), all[0]?.date ?? '');
  const from = filters.from ?? minDate;
  const to = filters.to ?? maxDate;
  const dates = from && to && from <= to ? dateRange(from, to) : [];

  const rows = all.filter(
    (r) => r.date >= from && r.date <= to && (!filters.service || r.service === filters.service),
  );
  const services = [...new Set(rows.map((r) => r.service))].sort();
  const windows = comparisonWindows(dates);
  const inDates = (list: string[]) => (r: UsageRecord) => list.includes(r.date);

  const serviceSummaries: ServiceSummary[] = services.map((service) => {
    const own = rows.filter((r) => r.service === service);
    const stats = windowStats(own, dates.length);
    let recent: WindowStats | null = null;
    let prior: WindowStats | null = null;
    let reasons: string[] = [];
    if (windows) {
      recent = windowStats(own.filter(inDates(windows.recentDates)), windows.days);
      prior = windowStats(own.filter(inDates(windows.priorDates)), windows.days);
      reasons = worseningReasons(recent, prior);
    }
    return {
      service,
      region: own[own.length - 1].region,
      days: own.length,
      requests: stats.requests,
      errors: stats.errors,
      errorRate: stats.errorRate,
      costUsd: round(sum(own.map((r) => r.cost_usd)), 2),
      p95Avg: stats.p95Avg,
      recent,
      prior,
      status: !windows ? 'not-enough-data' : reasons.length ? 'worsening' : 'ok',
      reasons,
    };
  });

  // Worst first: flagged services, then by how much the error rate moved.
  const errorChange = (s: ServiceSummary) =>
    s.recent?.errorRate != null && s.prior?.errorRate ? s.recent.errorRate / s.prior.errorRate : 1;
  serviceSummaries.sort((a, b) => b.reasons.length - a.reasons.length || errorChange(b) - errorChange(a));

  const total = windowStats(rows, dates.length);
  const costUsd = round(sum(rows.map((r) => r.cost_usd)), 2);

  // Daily series for the charts. null = no data that day (shown as a gap, not as zero).
  const series: Summary['daily']['series'] = {};
  for (const service of services) {
    const byDate = new Map(rows.filter((r) => r.service === service).map((r) => [r.date, r]));
    series[service] = {
      errorRatePct: dates.map((d) => {
        const r = byDate.get(d);
        return r && r.requests > 0 ? round((r.errors / r.requests) * 100, 3) : null;
      }),
      p95: dates.map((d) => byDate.get(d)?.p95_ms ?? null),
      costUsd: dates.map((d) => byDate.get(d)?.cost_usd ?? null),
    };
  }

  return {
    filters: { service: filters.service ?? null, from, to, days: dates.length },
    totals: {
      requests: total.requests,
      errors: total.errors,
      errorRate: total.errorRate,
      costUsd,
      costPerMillion: total.requests > 0 ? round((costUsd / total.requests) * 1e6, 2) : null,
    },
    window: windows
      ? {
          days: windows.days,
          recentFrom: windows.recentDates[0],
          recentTo: windows.recentDates[windows.recentDates.length - 1],
          priorFrom: windows.priorDates[0],
          priorTo: windows.priorDates[windows.priorDates.length - 1],
        }
      : null,
    overall: windows
      ? {
          recent: windowStats(rows.filter(inDates(windows.recentDates)), windows.days),
          prior: windowStats(rows.filter(inDates(windows.priorDates)), windows.days),
        }
      : null,
    services: serviceSummaries,
    worsening: serviceSummaries.filter((s) => s.status === 'worsening').map((s) => ({ service: s.service, reasons: s.reasons })),
    daily: { dates, series },
  };
}
