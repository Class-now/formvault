// Dev probe (not shipped): register the reference contract under another tail and call it,
// to tell a tenant/platform problem from a FormVault contract problem.
import { readFile } from "node:fs/promises";
import { getContractVersion, getNodeUrl } from "@terminal3/t3n-sdk";
import { operator } from "./t3n.ts";

const TAIL = process.env.PROBE_TAIL ?? "flight-probe";
const { client, did, tenant } = await operator();
const tid = did.replace(/^did:t3n:/, "");
try {
  const wasm = new Uint8Array(await readFile(process.argv[2]));
  console.log("register", await tenant.contracts.register({ tail: TAIL, version: "0.1.0", wasm }));
} catch (e) {
  console.log("register ERR", (e as Error).message);
}
const name = `z:${tid}:${TAIL}`;
const ver = await getContractVersion(getNodeUrl(), name).catch((e) => `ERR ${(e as Error).message}`);
console.log("version", ver);
for (const [fn, input] of (process.env.PROBE_TAIL ? [["ping", {}], ["kv", {}]] : [["search-offers", { origin: "x" }], ["book-offer", {}]]) as [string, object][]) {
  try {
    console.log(fn, await (client as any).executeAndDecode({ contract_id: name, contract_version: ver, function_name: fn, input }));
  } catch (e) {
    console.log(fn, "ERR", (e as Error).message);
  }
}
