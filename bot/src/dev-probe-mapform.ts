// Dev probe (not shipped): owner-path map-form then stats, to confirm KV writes work on testnet.
import { operator, CONTRACT_TAIL, CONTRACT_VERSION } from "./t3n.ts";

const { tenant } = await operator();
const formId = process.env.PROBE_FORM_ID ?? "1FAIpQLSdprobeFormVaultTestOnly000000000000000000000000";
const calls: [string, object][] = [
  ["map-form", { form_id: formId, fields: [{ entry: "entry.1", profile: "first_name" }, { entry: "entry.2", text: "probe" }] }],
  ["stats", {}],
];
for (const [fn, input] of calls) {
  try {
    console.log(fn, await tenant.contracts.execute(CONTRACT_TAIL, { version: CONTRACT_VERSION, functionName: fn, input }));
  } catch (e) {
    const err = e as any;
    console.log(fn, "ERR", err.message, err.detail ?? "");
  }
}
