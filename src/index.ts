// Entry point: load the JSON file, clean it once at start-up, start the server.

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { cleanRecords } from './clean.js';
import { createApp } from './server.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DATA_FILE = process.env.DATA_FILE ?? path.join(ROOT, 'data', 'service-usage.json');
const PORT = Number(process.env.PORT ?? 3000);

const raw = JSON.parse(readFileSync(DATA_FILE, 'utf8'));
const data = cleanRecords(raw);

console.log(`Loaded ${data.rawCount} rows -> ${data.records.length} clean rows, ${data.issues.length} data issues noted.`);
createApp(data).listen(PORT, () => {
  console.log(`Dashboard: http://localhost:${PORT}`);
});
