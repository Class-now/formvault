import { test } from "node:test";
import assert from "node:assert/strict";
import { dailySeries, renderDashboard } from "./dashboard-render.js";

test("dailySeries keeps the last snapshot of each day, oldest first", () => {
  const s = dailySeries([
    { at: "2026-11-26T10:00:00Z", users: 3, submissions: 4 },
    { at: "2026-11-25T09:00:00Z", users: 1, submissions: 1 },
    { at: "2026-11-25T21:00:00Z", users: 2, submissions: 2 },
  ]);
  assert.deepEqual(s.map((x) => [x.at.slice(0, 10), x.users]), [["2026-11-25", 2], ["2026-11-26", 3]]);
});

test("renderDashboard shows the latest counters and escapes the tenant", () => {
  const html = renderDashboard(
    [{ at: "2026-11-25T09:00:00Z", users: 7, submissions: 12 }],
    { tenant: "<x>", env: "production", botHandle: "@FormVaultT3Bot" },
  );
  assert.match(html, /<b>7<\/b><span>unique user DIDs/);
  assert.match(html, /<b>12<\/b><span>forms submitted/);
  assert.ok(html.includes("z:&lt;x&gt;:formvault"));
});

test("renderDashboard works with no data", () => {
  const html = renderDashboard([], { tenant: "t", env: "sandbox", botHandle: "@b" });
  assert.match(html, /No data yet/);
});
