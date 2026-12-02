import { describe, expect, it } from 'vitest';
import request from 'supertest';
import { readFileSync } from 'node:fs';
import { cleanRecords } from '../src/clean.js';
import { createApp } from '../src/createApp.js';

const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
const app = createApp(cleanRecords(raw));

describe('API', () => {
  it('GET /api/meta lists the 8 services and the date span', async () => {
    const res = await request(app).get('/api/meta');
    expect(res.status).toBe(200);
    expect(res.body.services).toHaveLength(8);
    expect(res.body).toMatchObject({ minDate: '2026-10-01', maxDate: '2026-10-30' });
  });

  it('GET /api/usage filters by service and date', async () => {
    const res = await request(app).get('/api/usage?service=search&from=2026-10-10&to=2026-10-12');
    expect(res.body).toHaveLength(3);
    expect(res.body.every((r: { service: string }) => r.service === 'search')).toBe(true);
  });

  it('GET /api/summary returns the worsening flag', async () => {
    const res = await request(app).get('/api/summary');
    expect(res.body.worsening[0].service).toBe('search');
  });

  it('GET /api/data-quality lists the issues', async () => {
    const res = await request(app).get('/api/data-quality');
    expect(res.body).toMatchObject({ rawRows: 241, cleanRows: 239 });
    expect(res.body.issues).toHaveLength(7);
  });

  it.each(['/api/summary?service=nope', '/api/summary?from=10/01/2026', '/api/summary?from=2026-10-20&to=2026-10-01'])(
    'rejects bad filters: %s',
    async (url) => {
      const res = await request(app).get(url);
      expect(res.status).toBe(400);
      expect(res.body.error).toBeTruthy();
    },
  );

  it('serves the page', async () => {
    const res = await request(app).get('/');
    expect(res.status).toBe(200);
    expect(res.text).toContain('<title>');
  });
});
