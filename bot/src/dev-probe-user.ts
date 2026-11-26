// Dev probe (not shipped): the bot's per-user path without Telegram.
//   PROBE_EMAIL=<addr> [PROBE_FORM_ID=<id>] npx tsx src/dev-probe-user.ts
// The OTP is read from the file in PROBE_OTP_FILE (default: $TEMP/fv-otp.txt) — write the emailed code there.
import { readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fetchForm } from "./forms.ts";
import { heuristicMap } from "./mapper.ts";
import { callContract, grantFormVault, sendForm, userSession } from "./t3n.ts";

const email = process.env.PROBE_EMAIL;
if (!email) throw new Error("set PROBE_EMAIL");
const otpFile = process.env.PROBE_OTP_FILE ?? join(tmpdir(), "fv-otp.txt");
await rm(otpFile, { force: true });

async function waitOtp(): Promise<string> {
  console.log(`OTP requested; write the code to ${otpFile}`);
  for (let i = 0; i < 600; i++) {
    const s = await readFile(otpFile, "utf8").catch(() => "");
    if (/^\d{4,8}$/.test(s.trim())) return s.trim();
    await new Promise((r) => setTimeout(r, 1000));
  }
  throw new Error("no OTP within 10 minutes");
}

const step = async <T>(name: string, f: () => Promise<T>) => {
  try {
    const r = await f();
    console.log(name, "OK", JSON.stringify(r ?? null).slice(0, 300));
    return r;
  } catch (e) {
    const err = e as any;
    console.log(name, "ERR", err.message, err.detail ? JSON.stringify(err.detail).slice(0, 300) : "");
    return undefined;
  }
};

const s = await userSession(email, waitOtp);
console.log("did", s.did);
// Fictional test persona — never real PII.
await step("profile", () => s.client.submitUserInput({ profile: { first_name: "Ada", last_name: "Testperson", phone_number: "+10000000000" } }));
await step("grant", () => grantFormVault(s.client, s.did));
// PROBE_FORM_URL: a real public form — read its questions and map them like the bot does, then submit.
const real = process.env.PROBE_FORM_URL ? await fetchForm(process.env.PROBE_FORM_URL) : undefined;
const formId = real?.formId ?? process.env.PROBE_FORM_ID ?? "1FAIpQLSdprobeFormVaultUserPath00000000000000000000000";
const fields = real
  ? heuristicMap(real.questions).map((f) => (f.profile ? f : { entry: f.entry, text: "FormVault end-to-end test" }))
  : [{ entry: "entry.1", profile: "first_name" }, { entry: "entry.2", text: "probe" }];
console.log("fields", JSON.stringify(fields));
if (real) {
  const req = new Set(real.questions.filter((q) => q.required).map((q) => q.entry));
  await step("send", () => sendForm(s.client, formId, fields, (e) => req.has(e)));
} else {
  await step("map-form", () => callContract(s.client, "map-form", { form_id: formId, fields }));
  if (process.env.PROBE_FORM_ID) await step("submit-form", () => callContract(s.client, "submit-form", { form_id: formId }));
}
await step("stats", () => callContract(s.client, "stats", {}));
process.exit(0);
