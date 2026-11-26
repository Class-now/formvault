// Takes a snapshot of the contract's public counters and rebuilds dashboard/index.html.
// Run hourly next to the bot:  T3N_API_KEY=... FORMVAULT_TENANT=... npm run dashboard
// Without T3N_API_KEY it only re-renders from the saved history (useful for screenshots).
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { renderDashboard, type Snapshot } from "./dashboard-render.js";

const here = dirname(fileURLToPath(import.meta.url));
const outDir = resolve(here, "../../dashboard");
const histPath = resolve(outDir, "history.json");
mkdirSync(outDir, { recursive: true });

const history: Snapshot[] = existsSync(histPath) ? JSON.parse(readFileSync(histPath, "utf8")) : [];

if (process.env.T3N_API_KEY) {
  const { operator, callContract, ENV } = await import("./t3n.js");
  const op = await operator();
  const s = await callContract<{ users: number; submissions: number }>(op.client, "stats", {});
  history.push({ at: new Date().toISOString(), users: s.users, submissions: s.submissions });
  writeFileSync(histPath, JSON.stringify(history, null, 1) + "\n");
  console.log(`[${ENV}] users=${s.users} submissions=${s.submissions}`);
}

const html = renderDashboard(history, {
  tenant: (process.env.FORMVAULT_TENANT ?? "<tenant>").replace(/^did:t3n:/, ""),
  env: process.env.T3N_ENV ?? "sandbox",
  botHandle: process.env.FORMVAULT_BOT ?? "@FormVaultT3Bot",
});
writeFileSync(resolve(outDir, "index.html"), html);
console.log(`wrote ${resolve(outDir, "index.html")} (${history.length} snapshots)`);
