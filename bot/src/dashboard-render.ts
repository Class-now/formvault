// Pure renderer for the public usage dashboard (no T3N calls here, so it is unit-testable).
// Input: snapshots of the contract's `stats` output taken over time.

export type Snapshot = { at: string; users: number; submissions: number };

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);

/** Keep one snapshot per UTC day (the last one), oldest first. */
export function dailySeries(snaps: Snapshot[]): Snapshot[] {
  const byDay = new Map<string, Snapshot>();
  for (const s of [...snaps].sort((a, b) => a.at.localeCompare(b.at))) byDay.set(s.at.slice(0, 10), s);
  return [...byDay.values()];
}

function lineChart(series: Snapshot[], key: "users" | "submissions", label: string): string {
  const W = 640, H = 220, L = 40, R = 12, T = 16, B = 28;
  if (series.length === 0) return `<p class="empty">No data yet.</p>`;
  const max = Math.max(1, ...series.map((s) => s[key]));
  const x = (i: number) => L + (series.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (series.length - 1));
  const y = (v: number) => T + (H - T - B) * (1 - v / max);
  const pts = series.map((s, i) => `${x(i).toFixed(1)},${y(s[key]).toFixed(1)}`).join(" ");
  const ticks = [0, Math.round(max / 2), max]
    .map((v) => `<line x1="${L}" x2="${W - R}" y1="${y(v)}" y2="${y(v)}" class="grid"/><text x="${L - 6}" y="${y(v) + 4}" text-anchor="end">${v}</text>`)
    .join("");
  const first = series[0].at.slice(0, 10), last = series[series.length - 1].at.slice(0, 10);
  return `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(label)} over time">${ticks}
<polyline points="${pts}" class="line"/>
${series.map((s, i) => `<circle cx="${x(i).toFixed(1)}" cy="${y(s[key]).toFixed(1)}" r="3" class="dot"><title>${s.at.slice(0, 10)}: ${s[key]}</title></circle>`).join("")}
<text x="${L}" y="${H - 8}">${first}</text><text x="${W - R}" y="${H - 8}" text-anchor="end">${last}</text></svg>`;
}

export function renderDashboard(snaps: Snapshot[], opts: { tenant: string; env: string; botHandle: string }): string {
  const series = dailySeries(snaps);
  const now = series[series.length - 1] ?? { at: new Date().toISOString(), users: 0, submissions: 0 };
  const rows = [...series].reverse()
    .map((s) => `<tr><td>${s.at.slice(0, 10)}</td><td>${s.users}</td><td>${s.submissions}</td></tr>`).join("");
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>FormVault Usage</title>
<style>
:root{--bg:#fafaf9;--fg:#1c1917;--mut:#78716c;--line:#0f766e;--grid:#e7e5e4;--card:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#1c1917;--fg:#fafaf9;--mut:#a8a29e;--line:#2dd4bf;--grid:#44403c;--card:#292524}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.5 system-ui,sans-serif}
main{max-width:720px;margin:0 auto;padding:24px 16px}
h1{font-size:22px;margin:0 0 4px}.sub{color:var(--mut);margin:0 0 20px}
.kpis{display:grid;grid-template-columns:repeat(auto-fit,minmax(150px,1fr));gap:12px;margin-bottom:20px}
.kpi{background:var(--card);border:1px solid var(--grid);border-radius:10px;padding:12px 14px}
.kpi b{display:block;font-size:28px}.kpi span{color:var(--mut);font-size:13px}
section{background:var(--card);border:1px solid var(--grid);border-radius:10px;padding:12px 14px;margin-bottom:16px}
h2{font-size:15px;margin:0 0 8px}svg{width:100%;height:auto}svg text{fill:var(--mut);font-size:11px}
.grid{stroke:var(--grid)}.line{fill:none;stroke:var(--line);stroke-width:2}.dot{fill:var(--line)}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}td,th{text-align:left;padding:4px 6px;border-bottom:1px solid var(--grid)}
.empty,footer{color:var(--mut);font-size:13px}code{font-size:12px;word-break:break-all}
</style></head><body><main>
<h1>FormVault — public usage</h1>
<p class="sub">Every user logs in with their own T3N DID; form answers are filled inside the T3N enclave from <code>{{profile.*}}</code> placeholders, so the bot never sees the PII. Counters come straight from the on-network <code>stats</code> function of contract <code>z:${esc(opts.tenant)}:formvault</code> (${esc(opts.env)}).</p>
<div class="kpis">
<div class="kpi"><b>${now.users}</b><span>unique user DIDs</span></div>
<div class="kpi"><b>${now.submissions}</b><span>forms submitted via the enclave</span></div>
<div class="kpi"><b>${esc(opts.botHandle)}</b><span>try it on Telegram</span></div>
</div>
<section><h2>Unique user DIDs</h2>${lineChart(series, "users", "Unique user DIDs")}</section>
<section><h2>Forms submitted</h2>${lineChart(series, "submissions", "Forms submitted")}</section>
<section><h2>Daily snapshots</h2><table><thead><tr><th>Date (UTC)</th><th>Users</th><th>Submissions</th></tr></thead><tbody>${rows || `<tr><td colspan="3" class="empty">No data yet.</td></tr>`}</tbody></table></section>
<footer>Last updated ${esc(now.at)}. Source: github repo <code>app/bot/src/dashboard.ts</code>.</footer>
</main></body></html>
`;
}
