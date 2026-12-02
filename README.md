# Service health: the morning dashboard

An operations lead has 30 days of usage data for 8 services and ten minutes each morning.
This is the page they open first. It answers three questions in this order:

1. **Is anything getting worse?** A banner at the top names any service whose error rate or
   latency has jumped recently, and says by how much.
2. **How bad is it overall?** Four numbers: services getting worse, recent error rate (vs the
   week before), cost, and request volume.
3. **Where exactly?** A table of services, worst first, and two daily charts where the problem
   service is drawn in red and the rest in grey.

On the real data the page flags **search**: its error rate went from 0.84% to 2.70% and its p95
latency from 331 ms to 1059 ms (last 7 days vs the 7 before). Every other service is flat.

## Run it

Needs Node.js 18 or newer.

One command (installs, then starts the API and the page):

```bash
npm install && npm start
```

Then open http://localhost:3000. After the first install, `npm start` alone is enough. (`PORT=4000 npm start` to use another port.)

```bash
npm test          # 35 tests: data cleaning, the trend rules, and the API
npm run profile   # prints the raw-data profile and every cleaning decision
npm run typecheck # TypeScript check
```

There is no build step: the server runs TypeScript directly with `tsx`, and the page is plain
HTML + JavaScript served by the same Express server.

## What the page shows, and why these numbers

| On the page | Why it is there |
| --- | --- |
| **"Needs attention" banner** | The one thing to act on. If it is green, the lead can close the tab. |
| **Services getting worse** (e.g. 1 / 8) | Says straight away whether today needs any time at all. |
| **Error rate, last 7 days**, with change vs the 7 days before | The best single "are users hurting?" number. Weighted by requests (total errors / total requests), so a small service with a bad day does not drown out the big ones. |
| **Cost in range**, with cost per day recently and its change | Spend is the other thing an ops lead answers for. Cost per day makes ranges of different lengths comparable. |
| **Requests in range**, errors, cost per 1M requests | Context for the other numbers: is a change caused by traffic? Cost per 1M requests shows which services are expensive to run (reports is ~50x notifications). |
| **Services table** | Per service: status, recent error rate and p95 with arrows, volume, cost. Sorted worst first. Click a row to focus the whole page on it. |
| **Daily error rate and p95 charts** | Show *when* it started (search turns around 21 Oct and keeps climbing). Worsening services are red, the rest grey, so the eye goes to the problem. Missing days show as gaps, not as zero. |
| **Data quality panel** | Every row the cleaner changed, dropped or flagged, with the row number in the source file. |

**Filters:** service, date range (from/to), and a search box that narrows the table and charts by
service name or region. All filters are checked by the API (bad dates, unknown services and
from-after-to return a clear 400 error).

### The "getting worse" rule

For the selected range, compare the **last 7 days** with **the 7 days before** (for ranges
shorter than 14 days, the window is half the range; below 4 days the check is switched off and
the page says so). A service is flagged if:

- its error rate rose by **at least 50%** *and* by **at least 0.1 percentage points**, or
- its average p95 latency rose by **at least 25%** *and* by **at least 20 ms**.

Why 7 days: traffic drops at weekends (search has ~half its weekday volume on Saturdays and
Sundays), so comparing whole weeks keeps the weekend dip from looking like a change.
The second condition in each pair stops tiny absolute changes from raising alarms. On this data
the next-highest service after search moves by 5%, so the thresholds are not close to the edge.
The thresholds live in one object (`RULES` in `src/analyze.ts`).

## Data issues found, and what I did

Found by `npm run profile` (see `scripts/profile.ts`) and handled in `src/clean.ts`.
Nothing is silently changed: each decision is listed on the page and at `/api/data-quality`.
241 rows go in, **239 rows** are used.

| # | Issue | Where | What I did | Why |
| --- | --- | --- | --- | --- |
| 1 | **Exact duplicate row** | payments-api, 2026-10-12 (rows 89 and 90 identical) | Dropped the copy | Counting it twice would inflate requests, errors and cost for that day. |
| 2 | **Inconsistent service name** | `"Payments-API"` on 2026-10-19 (row 151) | Names are trimmed and lower-cased | Same service, different spelling; otherwise it shows up as a 9th service. |
| 3 | **Conflicting duplicate / mislabelled row** | After fixing #2, payments-api has two rows for 2026-10-19 with very different numbers (588,035 requests vs its usual ~90,000) | Kept the row that matches payments-api's normal volume (row 146); dropped row 151 | Row 151's numbers (588k requests, 46 ms p95, $147) match **web-gateway**, which has no row that day, and it sits where web-gateway's row normally is in the file. It is almost certainly web-gateway's missing day with the wrong name. I did **not** move it to web-gateway automatically, because that is a guess; the page says so, and I would ask the data owner. |
| 4 | **Missing day** | web-gateway has no row for 2026-10-19 (29 days, not 30) | Left as a gap; reported | Inventing a value would hide the problem. Charts break the line there. Totals for web-gateway cover 29 days. |
| 5 | **Null p95 latency** | media-resize 2026-10-05, auth-api 2026-10-15 | Kept the rows; p95 set to null | Requests, errors and cost for those days are fine. Null p95 values are skipped in latency averages and appear as gaps. |
| 6 | **Negative cost** | search 2026-10-09: `-130.28` | Made it positive (130.28) and flagged it | Cost cannot be negative. At 130.28 the day costs ~$476 per 1M requests, in line with search's usual ~$475-525, so a flipped sign is the likely cause. |
| 7 | **Real trend, not a data error** | search error rate and p95 rising from ~21 Oct | Not cleaned; this is what the page points out | The values are plausible and consistent across fields; it looks like an incident, not bad data. |

The cleaner also checks for problems this file does not have but a future file might: invalid or
impossible dates, missing names, non-numeric or fractional counts, negative requests or errors,
and errors greater than requests. Those rows are dropped and reported. Numeric strings
(`"1000"`) are accepted. Each rule has a test in `tests/clean.test.ts`.

## How it is built

```
data/service-usage.json   the raw file, untouched
src/types.ts              the shapes of raw rows, clean rows and issues
src/clean.ts              raw rows -> clean rows + a list of issues (all data decisions live here)
src/analyze.ts            clean rows + filters -> totals, per-service stats, trend flags, chart series
src/createApp.ts          Express app: /api/meta, /api/usage, /api/summary, /api/data-quality, static page
src/index.ts              reads the file, cleans it once, starts the server
public/                   index.html, styles.css, app.js (plain JS; Chart.js served from node_modules)
scripts/profile.ts        data profiling report
tests/                    Vitest tests for cleaning, analysis and the API (supertest)
```

API (all accept optional `?service=<name>&from=YYYY-MM-DD&to=YYYY-MM-DD`):

- `GET /api/meta`: services, regions and the date span (used to build the filters)
- `GET /api/usage`: the cleaned rows
- `GET /api/summary`: everything the page displays
- `GET /api/data-quality`: every cleaning decision

The data is small (241 rows), so it is cleaned once at start-up and kept in memory. No database.

## How I checked my own work

- 35 automated tests: each cleaning rule on small hand-made rows, plus the full real file
  (exactly 239 rows, exactly these 7 issues, no impossible values left), the trend rule (including
  "small absolute change is not flagged"), window sizes, and every API endpoint including bad input.
- Ran the server and used the page in a browser: default view, service filter, a 14-day range
  (search is correctly "Stable" for 1-14 Oct), search box, invalid range error, and a phone-width
  viewport.
- That browser check found two bugs, both fixed: changing filters quickly could let an older API
  response overwrite a newer one (now only the latest request may update the page), and the
  layout scrolled sideways on phones.
- Compared the trend numbers for every service, to make sure only search is near the thresholds.

## What I'd change with more time

- **Ask about row 151** instead of guessing, and add a source-side check (unique service + date)
  so the problem is caught where the data is produced.
- **Smarter "getting worse" detection:** compare against each service's normal spread (e.g. a
  z-score against the last 30 days) instead of fixed ratios; add cost spikes and traffic drops as
  signals; show the "recent" window as a shaded band on the charts.
- **A real p95 over a window:** averaging daily p95 values is an approximation (percentiles do not
  average). With raw latency data I would compute the true p95 for the window.
- **Per-region view** once services run in more than one region.
- **Load data from a real source** (database or object storage) on a schedule, with the cleaning
  report stored per load, so the lead can see if data quality is getting worse too.
- **Front-end tests** (Playwright) for the filters, and moving the page to React if it grows past
  one screen.
- Accessibility pass (the charts need a table or text alternative for screen readers).

## How AI was used



What the agent did:

- Profiled the dataset and proposed how to handle each rough edge (the decisions are in the table
  above and in the comments at the top of `src/clean.ts`).
- Wrote the cleaning, analysis, API, page and tests, keeping to a stack I use every day
  (Node.js, Express, TypeScript) and keeping the code plain so it is easy to read and explain.
- Ran the tests, started the server, and used the page in a browser to check it. That check found
  the two bugs listed above, which it then fixed.

What was deliberately kept as human judgement: whether to reassign the mislabelled row (it is
reported, not moved), and the trend thresholds, which are simple, visible and easy to change.
