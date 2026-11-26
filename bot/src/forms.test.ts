import { test } from "node:test";
import assert from "node:assert/strict";
import { formIdFromUrl, parseFormHtml } from "./forms.ts";
import { heuristicMap } from "./mapper.ts";

// Shape of FB_PUBLIC_LOAD_DATA_ as served by docs.google.com/forms/d/e/<id>/viewform.
const data = [
  null,
  [
    "Seminar sign-up",
    [
      [111, "First name", null, 0, [[1001, null, 1]]],
      [112, "Last name", null, 0, [[1002, null, 1]]],
      [113, "Email address", "We will send the room number", 0, [[1003, null, 1]]],
      [114, "Section", null, 8], // section header: no inputs
      [115, "Which session?", null, 2, [[1005, [["Morning"], ["Afternoon"]], 0]]],
      [116, "Why do you want to join?", null, 1, [[1006, null, 0]]],
      [117, "電話番号", null, 0, [[1007, null, 0]]],
    ],
    null, null, null, null, null, null,
    "Seminar sign-up",
  ],
  "/forms",
  "Seminar sign-up",
];
const html = `<html><script>var FB_PUBLIC_LOAD_DATA_ = ${JSON.stringify(data)};</script></html>`;

test("formIdFromUrl accepts viewform links only", () => {
  assert.equal(formIdFromUrl("https://docs.google.com/forms/d/e/1FAIpQLSabc_-9/viewform?usp=sf_link"), "1FAIpQLSabc_-9");
  assert.equal(formIdFromUrl("https://forms.gle/xyz"), null);
});

test("parseFormHtml reads questions, skips headers", () => {
  const f = parseFormHtml("abc", html);
  assert.equal(f.title, "Seminar sign-up");
  assert.equal(f.questions.length, 6);
  assert.deepEqual(f.questions.map((q) => q.entry), [
    "entry.1001", "entry.1002", "entry.1003", "entry.1005", "entry.1006", "entry.1007",
  ]);
  const session = f.questions[3];
  assert.equal(session.kind, "choice");
  assert.deepEqual(session.options, ["Morning", "Afternoon"]);
  assert.equal(f.questions[4].kind, "paragraph");
  assert.equal(f.questions[0].required, true);
  assert.equal(f.questions[4].required, false);
});

test("parseFormHtml rejects non-form pages", () => {
  assert.throws(() => parseFormHtml("x", "<html>sign in</html>"), /not a public Google Form/);
});

test("heuristicMap maps personal fields and leaves the rest as text", () => {
  const f = parseFormHtml("abc", html);
  const m = heuristicMap(f.questions);
  assert.deepEqual(m.map((x) => x.profile ?? "-"), [
    "first_name", "last_name", "verified_contacts.email.value", "-", "-", "phone_number",
  ]);
  assert.equal(m[3].text, "");
});
