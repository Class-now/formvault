// Dev probe (not shipped): operator balance, FormVault organisation, and funding a user DID.
//   [FORMVAULT_ORG=did:t3n:...] PROBE_USER_DID=did:t3n:... npx tsx src/dev-probe-fund.ts
import { operator } from "./t3n.ts";

const { client, did } = await operator();
console.log("operator", did);
const step = async <T>(name: string, f: () => Promise<T>) => {
  try {
    const r = await f();
    console.log(name, "OK", JSON.stringify(r ?? null).slice(0, 400));
    return r;
  } catch (e) {
    const err = e as any;
    console.log(name, "ERR", err.message, err.detail ? JSON.stringify(err.detail).slice(0, 300) : "");
    return undefined;
  }
};
await step("balance", () => client.getBalance());
let org = process.env.FORMVAULT_ORG;
if (!org) org = (await step("createOrganisation", () => client.createOrganisation("FormVault")))?.toString();
console.log("org", org);
const user = process.env.PROBE_USER_DID;
if (org && user) {
  await step("addMember", () => client.addOrganisationMember(org!, user));
  await step("fund", () => client.fundAgent(user, Number(process.env.PROBE_AMOUNT ?? 50_000_000_000), { fromOrg: process.env.PROBE_FROM_ORG ? org : undefined }));
}
await step("balance-after", () => client.getBalance());
process.exit(0);
