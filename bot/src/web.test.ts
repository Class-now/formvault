import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanProfile, planRows, rateLimitLogin, HttpError } from "./web.ts";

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
    { title: "Name", required: true, profile: "first_name", text: null },
    { title: "Note", required: false, profile: null, text: "" },
  ]);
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
