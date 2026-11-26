// Dev probe (not shipped): call contracts through tenant.contracts.execute (owner path).
import { operator } from "./t3n.ts";

const { tenant } = await operator();
for (const [tail, fn] of [["ping-probe", "ping"], ["formvault", "stats"]]) {
  try {
    console.log(tail, fn, await tenant.contracts.execute(tail, { version: process.env.PROBE_VERSION ?? "0.2.1", functionName: fn, input: {} }));
  } catch (e) {
    const err = e as any;
    console.log(tail, fn, "ERR", err.message, err.detail ?? "");
  }
}
