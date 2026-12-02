// The HTTP layer: four small JSON endpoints plus the static page in /public.
// createApp() takes already-cleaned data, so tests can pass in their own records.

import express, { type Request, type Response } from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { summarize } from './analyze.js';
import type { CleanResult } from './types.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Reads ?service=&from=&to= and checks them. Returns an error message or the filters. */
function parseFilters(req: Request, services: string[]) {
  const pick = (name: string) => (typeof req.query[name] === 'string' ? (req.query[name] as string).trim() : '');
  const service = pick('service').toLowerCase();
  const from = pick('from');
  const to = pick('to');

  if (service && service !== 'all' && !services.includes(service)) {
    return { error: `Unknown service "${service}". Known: ${services.join(', ')}` };
  }
  for (const [name, value] of [['from', from], ['to', to]] as const) {
    if (value && !DATE_RE.test(value)) return { error: `"${name}" must be YYYY-MM-DD` };
  }
  if (from && to && from > to) return { error: '"from" must be on or before "to"' };

  return {
    filters: {
      service: service && service !== 'all' ? service : undefined,
      from: from || undefined,
      to: to || undefined,
    },
  };
}

export function createApp(data: CleanResult) {
  const app = express();
  const services = [...new Set(data.records.map((r) => r.service))].sort();
  const dates = data.records.map((r) => r.date).sort();

  // What the page needs to build its filters.
  app.get('/api/meta', (_req: Request, res: Response) => {
    res.json({
      services: services.map((s) => ({ name: s, region: data.records.find((r) => r.service === s)?.region })),
      minDate: dates[0],
      maxDate: dates[dates.length - 1],
    });
  });

  // Cleaned rows, filtered. Handy for anyone who wants the raw numbers behind the page.
  app.get('/api/usage', (req: Request, res: Response) => {
    const parsed = parseFilters(req, services);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    const { service, from, to } = parsed.filters;
    res.json(
      data.records.filter(
        (r) => (!service || r.service === service) && (!from || r.date >= from) && (!to || r.date <= to),
      ),
    );
  });

  // The numbers the page shows: totals, per-service table, worsening flags, daily series.
  app.get('/api/summary', (req: Request, res: Response) => {
    const parsed = parseFilters(req, services);
    if ('error' in parsed) return res.status(400).json({ error: parsed.error });
    res.json(summarize(data.records, parsed.filters));
  });

  // Every decision the cleaner made.
  app.get('/api/data-quality', (_req: Request, res: Response) => {
    res.json({ rawRows: data.rawCount, cleanRows: data.records.length, issues: data.issues });
  });

  app.use('/vendor/chart.js', express.static(path.join(ROOT, 'node_modules/chart.js/dist')));
  app.use(express.static(path.join(ROOT, 'public')));
  return app;
}
