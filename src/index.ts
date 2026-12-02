// Entry point: load the data, clean it once at start-up, start the server.
//
// The JSON is imported (not read from disk at runtime) so it is bundled with the code.
// That matters on Vercel, where files that are only read with fs at runtime are not
// shipped with the serverless function.
//
// Vercel also requires the entry file itself to import express, so the top-level app is
// created here and the routes from createApp() are mounted on it.

import express from 'express';
import raw from '../data/service-usage.json' with { type: 'json' };
import { cleanRecords } from './clean.js';
import { createApp } from './createApp.js';

const data = cleanRecords(raw);
const app = express();
app.use(createApp(data));

console.log(`Loaded ${data.rawCount} rows -> ${data.records.length} clean rows, ${data.issues.length} data issues noted.`);

// Locally we start our own server. On Vercel the platform calls the exported app instead.
if (!process.env.VERCEL) {
  const PORT = Number(process.env.PORT ?? 3000);
  app.listen(PORT, () => {
    console.log(`Dashboard: http://localhost:${PORT}`);
  });
}

export default app;
