import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { cleanRecords } from '../src/clean.js';
import { comparisonWindows, summarize, windowStats, worseningReasons } from '../src/analyze.js';
import type { UsageRecord } from '../src/types.js';

const rec = (date: string, service: string, over: Partial<UsageRecord> = {}): UsageRecord => ({
  date,
  service,
  region: 'ap-south-1',
  requests: 1000,
  errors: 2,
  p95_ms: 100,
  cost_usd: 10,
  ...over,
});

describe('windowStats', () => {
  it('weights error rate by requests and skips null p95 values', () => {
    const s = windowStats(
      [
        rec('2026-10-01', 'a', { requests: 900, errors: 9, p95_ms: null }),
        rec('2026-10-02', 'a', { requests: 100, errors: 91 }),
      ],
      2,
    );
    expect(s.errorRate).toBeCloseTo(0.1); // 100 / 1000, not the mean of 1% and 91%
    expect(s.p95Avg).toBe(100);
    expect(s.costPerDay).toBe(10);
  });
});

describe('worseningReasons', () => {
  const base = { requests: 1000, errors: 0, costPerDay: 1 };
  it('flags a big error-rate rise', () => {
    const reasons = worseningReasons({ ...base, errorRate: 0.03, p95Avg: 100 }, { ...base, errorRate: 0.01, p95Avg: 100 });
    expect(reasons).toHaveLength(1);
  });
  it('ignores a big relative rise that is tiny in absolute terms', () => {
    const reasons = worseningReasons({ ...base, errorRate: 0.0004, p95Avg: 100 }, { ...base, errorRate: 0.0001, p95Avg: 100 });
    expect(reasons).toEqual([]);
  });
  it('flags a p95 rise of 25% and 20 ms or more, but not a small one', () => {
    expect(worseningReasons({ ...base, errorRate: 0.01, p95Avg: 130 }, { ...base, errorRate: 0.01, p95Avg: 100 })[0]).toMatch(/p95/);
    expect(worseningReasons({ ...base, errorRate: 0.01, p95Avg: 50 }, { ...base, errorRate: 0.01, p95Avg: 40 })).toEqual([]);
  });
});

describe('comparisonWindows', () => {
  const days = (n: number) => Array.from({ length: n }, (_, i) => `2026-10-${String(i + 1).padStart(2, '0')}`);
  it('uses the last 7 days vs the 7 before when there is room', () => {
    const w = comparisonWindows(days(30))!;
    expect(w.recentDates).toEqual(days(30).slice(23));
    expect(w.priorDates).toEqual(days(30).slice(16, 23));
  });
  it('shrinks to half the range for short ranges, and gives up below 4 days', () => {
    expect(comparisonWindows(days(6))!.days).toBe(3);
    expect(comparisonWindows(days(3))).toBeNull();
  });
});

describe('summarize', () => {
  it('filters by service and date and leaves gaps as null', () => {
    const records = [rec('2026-10-01', 'a'), rec('2026-10-03', 'a'), rec('2026-10-02', 'b')];
    const s = summarize(records, { service: 'a', from: '2026-10-01', to: '2026-10-03' });
    expect(s.services.map((x) => x.service)).toEqual(['a']);
    expect(s.totals.requests).toBe(2000);
    expect(s.daily.series.a.errorRatePct).toEqual([0.2, null, 0.2]);
  });

  it('flags only search as worsening on the real data', () => {
    const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
    const s = summarize(cleanRecords(raw).records);
    expect(s.window).toMatchObject({ recentFrom: '2026-10-24', recentTo: '2026-10-30', priorFrom: '2026-10-17' });
    expect(s.worsening.map((w) => w.service)).toEqual(['search']);
    expect(s.services[0].service).toBe('search'); // worst first
  });
});
