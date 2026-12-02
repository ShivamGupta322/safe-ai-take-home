import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { cleanRecords } from '../src/clean.js';

const row = (over: Record<string, unknown> = {}) => ({
  date: '2026-10-01',
  service: 'auth-api',
  region: 'ap-south-1',
  requests: 1000,
  errors: 10,
  p95_ms: 100,
  cost_usd: 5,
  ...over,
});

describe('cleanRecords: single-row rules', () => {
  it('keeps a valid row unchanged and reports nothing', () => {
    const { records, issues } = cleanRecords([row()]);
    expect(records).toEqual([row()]);
    expect(issues).toEqual([]);
  });

  it('normalises service and region names', () => {
    const { records, issues } = cleanRecords([row({ service: ' Payments-API ', region: 'AP-South-1' })]);
    expect(records[0].service).toBe('payments-api');
    expect(records[0].region).toBe('ap-south-1');
    expect(issues[0]).toMatchObject({ type: 'name-normalised', action: 'fixed' });
  });

  it('keeps a row with a null p95 but sets p95 to null and flags it', () => {
    const { records, issues } = cleanRecords([row({ p95_ms: null })]);
    expect(records[0].p95_ms).toBeNull();
    expect(records[0].requests).toBe(1000);
    expect(issues[0]).toMatchObject({ type: 'missing-value', action: 'flagged' });
  });

  it('turns a negative cost positive and records the fix', () => {
    const { records, issues } = cleanRecords([row({ cost_usd: -130.28 })]);
    expect(records[0].cost_usd).toBe(130.28);
    expect(issues[0]).toMatchObject({ type: 'negative-value', action: 'fixed' });
  });

  it('accepts numeric strings', () => {
    const { records } = cleanRecords([row({ requests: '1000', errors: '10' })]);
    expect(records[0].requests).toBe(1000);
  });

  it.each([
    ['bad date', { date: '2026-13-40' }, 'invalid-row'],
    ['missing service', { service: '' }, 'invalid-row'],
    ['non-numeric requests', { requests: 'lots' }, 'invalid-row'],
    ['fractional errors', { errors: 1.5 }, 'invalid-row'],
    ['negative requests', { requests: -5 }, 'negative-value'],
    ['errors > requests', { errors: 2000 }, 'errors-exceed-requests'],
  ])('drops a row with %s', (_name, over, type) => {
    const { records, issues } = cleanRecords([row(over)]);
    expect(records).toHaveLength(0);
    expect(issues[0]).toMatchObject({ type, action: 'dropped' });
  });

  it('throws when the input is not an array', () => {
    expect(() => cleanRecords({})).toThrow();
  });
});

describe('cleanRecords: duplicates and gaps', () => {
  it('counts an exact duplicate once', () => {
    const { records, issues } = cleanRecords([row(), row()]);
    expect(records).toHaveLength(1);
    expect(issues).toEqual([expect.objectContaining({ type: 'exact-duplicate', sourceIndex: 1 })]);
  });

  it('for conflicting duplicates keeps the copy that matches the usual volume', () => {
    const { records, issues } = cleanRecords([
      row({ date: '2026-10-01' }),
      row({ date: '2026-10-02' }),
      row({ date: '2026-10-03', requests: 50000, errors: 5 }), // the odd one out
      row({ date: '2026-10-03', requests: 1100 }),
    ]);
    expect(records.filter((r) => r.date === '2026-10-03')).toEqual([row({ date: '2026-10-03', requests: 1100 })]);
    expect(issues).toContainEqual(expect.objectContaining({ type: 'conflicting-duplicate', sourceIndex: 2 }));
  });

  it('reports missing days and does not invent rows', () => {
    const { records, issues } = cleanRecords([row({ date: '2026-10-01' }), row({ date: '2026-10-03' })]);
    expect(records).toHaveLength(2);
    expect(issues).toEqual([expect.objectContaining({ type: 'missing-day', date: '2026-10-02', action: 'flagged' })]);
  });

  it('points out when a dropped duplicate looks like the service with a missing day', () => {
    const web = (date: string) => row({ service: 'web-gateway', date, requests: 500000 });
    const pay = (date: string) => row({ service: 'payments-api', date, requests: 1000 });
    const { issues } = cleanRecords([
      pay('2026-10-01'),
      web('2026-10-01'),
      pay('2026-10-02'),
      row({ service: 'Payments-API', date: '2026-10-02', requests: 510000 }), // mislabelled
      pay('2026-10-03'),
      web('2026-10-03'),
    ]);
    const gap = issues.find((i) => i.type === 'missing-day');
    expect(gap).toMatchObject({ service: 'web-gateway', date: '2026-10-02' });
    expect(gap?.detail).toMatch(/probably this day mislabelled/);
  });
});

describe('cleanRecords on the real dataset', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const { records, issues } = cleanRecords(raw);

  it('ends with 239 rows across 8 services and 30 days', () => {
    expect(raw).toHaveLength(241);
    expect(records).toHaveLength(239);
    expect(new Set(records.map((r) => r.service)).size).toBe(8);
    expect(new Set(records.map((r) => r.date)).size).toBe(30);
  });

  it('finds each known rough edge', () => {
    const found = issues.map((i) => `${i.type}:${i.service}:${i.date}`).sort();
    expect(found).toEqual(
      [
        'conflicting-duplicate:payments-api:2026-10-19',
        'exact-duplicate:payments-api:2026-10-12',
        'missing-day:web-gateway:2026-10-19',
        'missing-value:auth-api:2026-10-15',
        'missing-value:media-resize:2026-10-05',
        'name-normalised:payments-api:2026-10-19',
        'negative-value:search:2026-10-09',
      ].sort(),
    );
  });

  it('leaves no impossible values behind', () => {
    for (const r of records) {
      expect(r.cost_usd).toBeGreaterThanOrEqual(0);
      expect(r.errors).toBeLessThanOrEqual(r.requests);
      expect(r.service).toBe(r.service.toLowerCase());
    }
  });
});
