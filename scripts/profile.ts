// Profiles the raw dataset and prints what the cleaner decided.
// Run with: npm run profile

import { readFileSync } from 'node:fs';
import { cleanRecords } from '../src/clean.js';
import { summarize } from '../src/analyze.js';

const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8')) as Record<string, unknown>[];

console.log(`Raw rows: ${raw.length}`);

// Field types, so wrong types and nulls show up.
const types: Record<string, Record<string, number>> = {};
for (const row of raw) {
  for (const [key, value] of Object.entries(row)) {
    const t = value === null ? 'null' : typeof value;
    types[key] ??= {};
    types[key][t] = (types[key][t] ?? 0) + 1;
  }
}
console.log('\nField types:', types);

// Distinct raw names, so inconsistent spelling or casing shows up.
const count = (key: string) =>
  raw.reduce<Record<string, number>>((acc, r) => ((acc[String(r[key])] = (acc[String(r[key])] ?? 0) + 1), acc), {});
console.log('\nRaw service names:', count('service'));
console.log('Raw regions:', count('region'));

const { records, issues } = cleanRecords(raw);
console.log(`\nClean rows: ${records.length}. Issues: ${issues.length}`);
for (const i of issues) {
  console.log(`- [${i.action}] ${i.type} ${i.service ?? ''} ${i.date ?? ''} (row ${i.sourceIndex ?? '-'}): ${i.detail}`);
}

const s = summarize(records);
console.log(`\nWorsening (last ${s.window?.days} days vs prior):`, s.worsening);
