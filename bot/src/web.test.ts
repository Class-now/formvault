import { test } from "node:test";
import assert from "node:assert/strict";
import { applyAnswers, cleanProfile, demoFields, memoryCounts, planRows, profileFromIdToken, rateLimitLogin, sweep, HttpError } from "./web.ts";

test("applyAnswers fills only unmapped questions", () => {
  const f = applyAnswers(
    [{ entry: "entry.1", profile: "first_name" }, { entry: "entry.2", text: "" }],
    { "entry.1": "hijack", "entry.2": "Because" },
  );
  assert.deepEqual(f, [{ entry: "entry.1", profile: "first_name" }, { entry: "entry.2", text: "Because" }]);
  assert.deepEqual(applyAnswers([{ entry: "e", text: "x" }], null), [{ entry: "e", text: "x" }]);
});

test("profileFromIdToken reads Google name claims", () => {
  const tok = (o: object) => `h.${Buffer.from(JSON.stringify(o)).toString("base64url")}.s`;
  assert.deepEqual(profileFromIdToken(tok({ given_name: "花子", family_name: "山田", name: "山田花子" })), { first_name: "花子", last_name: "山田" });
  assert.deepEqual(profileFromIdToken(tok({ name: "Ada" })), { first_name: "Ada" });
  assert.deepEqual(profileFromIdToken("garbage"), {});
});

test("cleanProfile keeps known keys only, trims, drops empty and long values", () => {
  const p = cleanProfile({ first_name: " Ada ", last_name: "", evil: "x", address: "a".repeat(201), role: 3 });
  assert.deepEqual(p, { first_name: "Ada" });
  assert.deepEqual(cleanProfile(null), {});
});

test("planRows shows the placeholder target or the literal text", () => {
  const form = {
    formId: "f",
    title: "T",
    questions: [
      { entry: "entry.1", title: "Name", help: "", kind: "text" as const, options: [], required: true },
      { entry: "entry.2", title: "Note", help: "", kind: "text" as const, options: [], required: false },
    ],
  };
  const rows = planRows(form, [{ entry: "entry.1", profile: "first_name" }, { entry: "entry.2", text: "" }]);
  assert.deepEqual(rows, [
    { entry: "entry.1", title: "Name", required: true, kind: "text", options: [], profile: "first_name", text: null },
    { entry: "entry.2", title: "Note", required: false, kind: "text", options: [], profile: null, text: "" },
  ]);
});

test("the demo sends fixed samples only and rejects newly required questions", () => {
  const question = (entry: string, title: string, required: boolean) => ({
    entry, title, required, kind: "text" as const, help: "", options: [],
  });
  const form = {
    formId: "1FAIpQLScr18kZ66H-egOf9do9sg2VIw9uQvLYdRmK6VdpKwZKyDLCCA",
    title: "FormVault demo",
    questions: [
      question("entry.2033044290", "First name", true),
      question("entry.1061714046", "Last name", true),
      question("entry.690556623", "Phone number", false),
    ],
  };
  assert.deepEqual(demoFields(form, "ja"), [
    { entry: "entry.2033044290", text: "デモ" },
    { entry: "entry.1061714046", text: "フォームボルト" },
    { entry: "entry.690556623", text: "" },
  ]);
  assert.equal(demoFields(form, "en")[0].text, "Demo");
  assert.throws(() => demoFields({ ...form, formId: "other-form" }, "en"), /demo_unavailable/);
  assert.throws(() => demoFields({
    ...form, questions: [...form.questions, question("entry.1", "Email", true)],
  }, "en"), /demo_unavailable/);
});

test("rateLimitLogin: one code per email per 10 minutes, 6 per IP per hour", () => {
  const t0 = 1_000_000_000_000;
  rateLimitLogin("a@x.io", "1.1.1.1", t0);
  assert.throws(() => rateLimitLogin("a@x.io", "2.2.2.2", t0 + 60_000), (e: unknown) => e instanceof HttpError && e.message === "wait_email");
  rateLimitLogin("a@x.io", "2.2.2.2", t0 + 11 * 60_000);
  for (let i = 0; i < 5; i++) rateLimitLogin(`u${i}@x.io`, "3.3.3.3", t0 + i);
  rateLimitLogin("u5@x.io", "3.3.3.3", t0 + 6);
  assert.throws(() => rateLimitLogin("u6@x.io", "3.3.3.3", t0 + 7), (e: unknown) => e instanceof HttpError && e.message === "wait_ip");
});

test("sweep: rate-limit records (email, IP) are forgotten within an hour, as web/privacy.html says", () => {
  const t0 = 2_000_000_000_000;
  rateLimitLogin("sweep@x.io", "9.9.9.9", t0);
  sweep(t0 + 5 * 60_000);
  assert.ok(memoryCounts().emails >= 1);
  sweep(t0 + 61 * 60_000);
  const c = memoryCounts();
  assert.equal(c.emails, 0);
  assert.equal(c.ips, 0);
  rateLimitLogin("sweep@x.io", "9.9.9.9", t0 + 61 * 60_000);
});
