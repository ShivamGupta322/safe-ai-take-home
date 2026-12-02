// Front end: reads the filters, calls the API, draws the page.
// Plain JavaScript on purpose: no build step, easy to read top to bottom.

const $ = (id) => document.getElementById(id);
const state = { meta: null, summary: null, charts: {} };

// ---------- small formatting helpers ----------
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const pct = (x, dp = 2) => (x == null ? '–' : (x * 100).toFixed(dp) + '%');
const ms = (x) => (x == null ? '–' : Math.round(x) + ' ms');
const usd = (x) => (x == null ? '–' : '$' + x.toLocaleString('en-US', { maximumFractionDigits: 0 }));
const big = (x) => (x == null ? '–' : x >= 1e6 ? (x / 1e6).toFixed(1) + 'M' : x >= 1e3 ? (x / 1e3).toFixed(0) + 'k' : String(x));

/** Arrow + % change. For errors and latency, up is bad. */
function change(now, before) {
  if (now == null || before == null || before === 0) return '';
  const diff = now / before - 1;
  if (Math.abs(diff) < 0.05) return `<span class="flat">≈ flat</span>`;
  const cls = diff > 0 ? 'up-bad' : 'down-good';
  return `<span class="${cls}">${diff > 0 ? '▲' : '▼'} ${Math.abs(diff * 100).toFixed(0)}%</span>`;
}

// ---------- data loading ----------
async function getJSON(url) {
  const res = await fetch(url);
  const body = await res.json();
  if (!res.ok) throw new Error(body.error || `Request failed: ${res.status}`);
  return body;
}

function query() {
  const p = new URLSearchParams();
  if ($('service').value !== 'all') p.set('service', $('service').value);
  if ($('from').value) p.set('from', $('from').value);
  if ($('to').value) p.set('to', $('to').value);
  return p.toString();
}

let latestRequest = 0;
async function refresh() {
  // If filters change quickly, an older response can arrive after a newer one.
  // Each call gets a number, and only the newest call may update the page.
  const requestId = ++latestRequest;
  try {
    $('error').hidden = true;
    const summary = await getJSON('/api/summary?' + query());
    if (requestId !== latestRequest) return;
    state.summary = summary;
    render();
  } catch (err) {
    if (requestId !== latestRequest) return;
    $('error').textContent = err.message;
    $('error').hidden = false;
  }
}

/** Services that match the search box (by name or region). */
function visibleServices() {
  const term = $('search').value.trim().toLowerCase();
  return state.summary.services.filter((s) => !term || s.service.includes(term) || s.region.includes(term));
}

// ---------- rendering ----------
function render() {
  const s = state.summary;
  const w = s.window;
  $('asOf').textContent = `${s.filters.from} to ${s.filters.to} (${s.filters.days} days)` +
    (s.filters.service ? ` · ${s.filters.service}` : ' · all services');
  $('windowHint').textContent = w
    ? `Recent = ${w.recentFrom} → ${w.recentTo}, compared with ${w.priorFrom} → ${w.priorTo}`
    : 'Pick at least 4 days to compare recent days with the days before.';
  renderAttention(s);
  renderKpis(s);
  renderTable();
  renderCharts();
}

function renderAttention(s) {
  const box = $('attention');
  if (!s.window) {
    box.className = 'attention neutral';
    box.innerHTML = '<h2>Trend check off</h2>The range is too short to compare recent days with earlier ones.';
  } else if (s.worsening.length === 0) {
    box.className = 'attention good';
    box.innerHTML = `<h2>Nothing is getting worse</h2>No service's error rate or p95 latency rose sharply in the last ${s.window.days} days.`;
  } else {
    box.className = 'attention bad';
    box.innerHTML =
      `<h2>Needs attention: ${s.worsening.length} service${s.worsening.length > 1 ? 's' : ''} getting worse</h2><ul>` +
      s.worsening
        .map((x) => `<li><button data-service="${esc(x.service)}">${esc(x.service)}</button>: ${x.reasons.map(esc).join('; ')}</li>`)
        .join('') +
      '</ul>';
  }
  box.querySelectorAll('button[data-service]').forEach((b) => b.addEventListener('click', () => focusService(b.dataset.service)));
}

function renderKpis(s) {
  const o = s.overall;
  const flagged = s.worsening.length;
  const cards = [
    {
      label: 'Services getting worse',
      value: `${flagged} / ${s.services.length}`,
      note: flagged ? s.worsening.map((x) => esc(x.service)).join(', ') : 'all stable',
    },
    {
      label: o ? `Error rate, last ${s.window.days} days` : 'Error rate',
      value: pct(o ? o.recent.errorRate : s.totals.errorRate),
      note: o ? `${change(o.recent.errorRate, o.prior.errorRate)} vs ${pct(o.prior.errorRate)} the ${s.window.days} days before` : 'whole range',
    },
    {
      label: 'Cost in range',
      value: usd(s.totals.costUsd),
      note: o ? `${usd(o.recent.costPerDay)}/day recently ${change(o.recent.costPerDay, o.prior.costPerDay)}` : '',
    },
    {
      label: 'Requests in range',
      value: big(s.totals.requests),
      note: `${big(s.totals.errors)} errors · ${usd(s.totals.costPerMillion)} per 1M requests`,
    },
  ];
  $('kpis').innerHTML = cards
    .map((c) => `<div class="kpi"><div class="label">${c.label}</div><div class="value">${c.value}</div><div class="note">${c.note}</div></div>`)
    .join('');
}

function renderTable() {
  const rows = visibleServices();
  const tbody = $('table').querySelector('tbody');
  if (rows.length === 0) {
    tbody.innerHTML = '<tr><td colspan="7" class="hint">No service matches the search.</td></tr>';
    return;
  }
  tbody.innerHTML = rows
    .map((r) => {
      const label = { worsening: 'Getting worse', ok: 'Stable', 'not-enough-data': 'Not enough data' }[r.status];
      const perM = r.requests ? (r.costUsd / r.requests) * 1e6 : null;
      return `<tr data-service="${esc(r.service)}" title="${esc(r.reasons.join('; '))}">
        <td><strong>${esc(r.service)}</strong><br><span class="region">${esc(r.region)} · ${r.days} days of data</span></td>
        <td><span class="badge ${r.status}">${label}</span></td>
        <td class="num">${pct(r.recent ? r.recent.errorRate : r.errorRate)}<br>${r.recent ? change(r.recent.errorRate, r.prior.errorRate) : ''}</td>
        <td class="num">${ms(r.recent ? r.recent.p95Avg : r.p95Avg)}<br>${r.recent ? change(r.recent.p95Avg, r.prior.p95Avg) : ''}</td>
        <td class="num">${big(r.requests)}</td>
        <td class="num">${usd(r.costUsd)}</td>
        <td class="num">${usd(perM)}</td>
      </tr>`;
    })
    .join('');
  tbody.querySelectorAll('tr[data-service]').forEach((tr) => tr.addEventListener('click', () => focusService(tr.dataset.service)));
}

// Worsening services get a strong colour; stable ones are drawn in grey so the problem stands out.
const PALETTE = ['#1f77b4', '#e8710a', '#2ca02c', '#9467bd', '#8c564b', '#e377c2', '#17becf', '#bcbd22'];

function renderCharts() {
  const s = state.summary;
  const shown = visibleServices().map((x) => x.service);
  const flagged = new Set(s.worsening.map((x) => x.service));
  const single = shown.length === 1;

  const datasets = (field) =>
    shown.map((name, i) => {
      const hot = flagged.has(name);
      const color = hot ? '#d32f2f' : single ? PALETTE[i % PALETTE.length] : 'rgba(128,140,155,0.55)';
      return {
        label: name + (hot ? ' (getting worse)' : ''),
        data: s.daily.series[name][field],
        borderColor: color,
        backgroundColor: color,
        borderWidth: hot || single ? 2.5 : 1.25,
        pointRadius: 0,
        spanGaps: false, // a missing day shows as a gap, not a made-up line
        tension: 0.2,
        order: hot ? 0 : 1,
      };
    });

  drawChart('errChart', s.daily.dates, datasets('errorRatePct'), '%');
  drawChart('p95Chart', s.daily.dates, datasets('p95'), ' ms');
}

function drawChart(id, labels, datasets, unit) {
  if (typeof Chart === 'undefined') return; // chart library failed to load; the rest of the page still works
  state.charts[id]?.destroy();
  const textColor = getComputedStyle(document.body).color;
  state.charts[id] = new Chart($(id), {
    type: 'line',
    data: { labels: labels.map((d) => d.slice(5)), datasets },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      animation: false,
      interaction: { mode: 'index', intersect: false },
      plugins: {
        legend: { position: 'bottom', labels: { color: textColor, boxWidth: 12 } },
        tooltip: { callbacks: { label: (c) => `${c.dataset.label}: ${c.parsed.y ?? 'no data'}${unit}` } },
      },
      scales: {
        x: { ticks: { color: textColor, maxTicksLimit: 10 } },
        y: { beginAtZero: true, ticks: { color: textColor } },
      },
    },
  });
}

async function renderDataQuality() {
  const dq = await getJSON('/api/data-quality');
  const counts = dq.issues.reduce((acc, i) => ((acc[i.action] = (acc[i.action] || 0) + 1), acc), {});
  $('dqSummary').textContent =
    `${dq.rawRows} rows in the file → ${dq.cleanRows} used. ` +
    Object.entries(counts).map(([k, v]) => `${v} ${k}`).join(', ');
  $('dqList').innerHTML = dq.issues
    .map(
      (i) => `<li><span class="tag ${i.action}">${i.action}</span><strong>${esc(i.service ?? '')} ${esc(i.date ?? '')}</strong>
        ${i.sourceIndex != null ? `<span class="hint">(row ${i.sourceIndex})</span>` : ''}<br>${esc(i.detail)}</li>`,
    )
    .join('');
}

function focusService(name) {
  $('service').value = name;
  $('search').value = '';
  refresh();
}

// ---------- start-up ----------
async function init() {
  try {
    state.meta = await getJSON('/api/meta');
  } catch (err) {
    $('error').textContent = 'Could not reach the API: ' + err.message;
    $('error').hidden = false;
    return;
  }
  const { services, minDate, maxDate } = state.meta;
  for (const s of services) $('service').insertAdjacentHTML('beforeend', `<option value="${esc(s.name)}">${esc(s.name)}</option>`);
  for (const id of ['from', 'to']) {
    $(id).min = minDate;
    $(id).max = maxDate;
  }
  $('from').value = minDate;
  $('to').value = maxDate;

  ['service', 'from', 'to'].forEach((id) => $(id).addEventListener('change', refresh));
  $('search').addEventListener('input', () => state.summary && (renderTable(), renderCharts()));
  $('reset').addEventListener('click', () => {
    $('service').value = 'all';
    $('from').value = minDate;
    $('to').value = maxDate;
    $('search').value = '';
    refresh();
  });

  await refresh();
  renderDataQuality().catch(() => {});
}

init();
