// One-time operator setup: register the TEE contract and create its KV maps.
//   T3N_API_KEY=... npm run setup            (sandbox)
//   T3N_ENV=production T3N_API_KEY=... npm run setup
import { readFile } from "node:fs/promises";
import { CONTRACT_TAIL, CONTRACT_VERSION, ENV, operator } from "./t3n.ts";

const WASM = new URL("../../contract/target/wasm32-wasip2/release/z_formvault.wasm", import.meta.url);

const { client, did, tenant } = await operator();
console.log(`operator ${did} on ${ENV}`);

try {
  console.log("claim:", await tenant.tenant.claim());
} catch (e) {
  console.log("claim skipped:", (e as Error).message);
}
console.log("tenant:", await tenant.tenant.me());

for (const tail of ["forms", "stats"]) {
  try {
    // readers "all": the contract reads its own maps; values hold no PII (field names and counters only)
    await tenant.maps.create({ tail, visibility: "private", writers: "all", readers: "all" });
    console.log(`map ${tail}: created`);
  } catch (e) {
    console.log(`map ${tail}:`, (e as Error).message);
  }
}

const wasm = new Uint8Array(await readFile(WASM));
let reg: unknown;
try {
  reg = await tenant.contracts.register({
    tail: CONTRACT_TAIL,
    version: CONTRACT_VERSION,
    wasm,
    public_functions: ["map-form", "submit-form", "stats"],
  });
} catch (e) {
  reg = `skipped: ${(e as Error).message}`;
}
console.log("registered:", reg);

function fn(name: string, summary: string, mutates: boolean, props: object, required: string[], returns: object) {
  return {
    name,
    summary,
    mutates,
    auth: {},
    params_schema: { type: "object", properties: props, required },
    returns: { type: "object", properties: returns },
    errors: [],
    examples: [],
  };
}

await tenant.contracts.setDescriptor({
  tail: CONTRACT_TAIL,
  version: CONTRACT_VERSION,
  descriptor: {
    summary: "Fill public Google Forms from your T3N profile; PII is injected inside the enclave.",
    tags: ["forms", "privacy", "pii", "telegram"],
    // The node requires auth / params_schema / returns / errors / examples on every function (checked on sandbox 11-15).
    functions: [
      fn("map-form", "Save which form entry maps to which profile field (no values).", true,
        { form_id: { type: "string" }, fields: { type: "array" } }, ["form_id", "fields"],
        { ok: { type: "boolean" } }),
      fn("submit-form", "POST the form with {{profile.*}} placeholders resolved in the TEE.", true,
        { form_id: { type: "string" }, overrides: { type: "array" } }, ["form_id"],
        { status: { type: "integer" }, accepted: { type: "boolean" } }),
      fn("stats", "Public usage counters.", false, {}, [],
        { users: { type: "integer" }, submissions: { type: "integer" } }),
    ],
  },
});

console.log(`\nFORMVAULT_TENANT=${did.replace(/^did:t3n:/, "")}`);
console.log("balance:", await client.getBalance());
