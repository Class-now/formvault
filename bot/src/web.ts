// FormVault on the web: the same agent as the Telegram bot, opened from a plain link (no app to install).
//   POST /api/login   {email, locale}   → T3N emails a one-time code; the user's own DID is created on first login
//   POST /api/otp     {code}            → finish the login, sponsor starter credit, grant FormVault (submit-form only)
//   POST /api/demo    {locale}          → preview fixed sample answers for FormVault's test form
//   POST /api/profile {profile}         → saved to the user's T3N profile (submitUserInput); never stored or logged here
//   POST /api/plan    {url}             → read the public Google Form, map questions to {{profile.*}} placeholders
//   POST /api/send                      → map-form + submit-form inside the TEE
//   POST /api/forget                    → revoke the grant and drop the session
//   GET  /api/health
// The page itself is static (app/web/index.html on GitHub Pages); it finds this server through api.json.
// Sessions live in memory only (header X-FV-Session). A restart just asks the user to log in again.
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { randomUUID } from "node:crypto";
import type { T3nClient } from "@terminal3/t3n-sdk";
import { fetchForm, formIdFromUrl, type ParsedForm } from "./forms.ts";
import { llmMap, PROFILE_FIELDS, type FieldMap } from "./mapper.ts";
import { googleSession, grantFormVault, revokeFormVault, sendForm, sponsorUser, userSession } from "./t3n.ts";

const PORT = Number(process.env.FORMVAULT_WEB_PORT ?? 8787);
const ORIGINS = (process.env.FORMVAULT_WEB_ORIGINS ?? "https://class-now.github.io,http://localhost:8788").split(",");
const SESSION_TTL = 60 * 60 * 1000;
const OTP_WAIT = 10 * 60 * 1000;
// One login per email per 10 minutes and 6 per IP per hour: the 11-22 Telegram loop sent ~10 OTP mails in 40 minutes.
const EMAIL_GAP = 10 * 60 * 1000;
const IP_LIMIT = 6;
const DEMO_FORM_ID = "1FAIpQLScr18kZ66H-egOf9do9sg2VIw9uQvLYdRmK6VdpKwZKyDLCCA";
const DEMO_FORM_URL = `https://docs.google.com/forms/d/e/${DEMO_FORM_ID}/viewform`;

interface Session {
  email: string;
  client?: T3nClient;
  did?: string;
  otp?: (code: string) => void;
  login?: Promise<void>;
  error?: string;
  pending?: { id: string; form: ParsedForm; fields: FieldMap[]; demo: boolean };
  seen: number;
}
const sessions = new Map<string, Session>();
const lastLoginByEmail = new Map<string, number>();
const loginsByIp = new Map<string, number[]>();

export const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const PROFILE_KEYS = PROFILE_FIELDS.filter((f) => !f.includes("."));

export class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

/** Keep only known profile keys with short non-empty string values. */
export function cleanProfile(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== "object") return out;
  for (const k of PROFILE_KEYS) {
    const v = (input as Record<string, unknown>)[k];
    if (typeof v === "string" && v.trim() && v.length <= 200) out[k] = v.trim();
  }
  return out;
}

/** What the page shows for each question before the user presses Send. */
export function planRows(form: ParsedForm, fields: FieldMap[]) {
  return form.questions.map((q, i) => ({
    entry: q.entry,
    title: q.title,
    required: q.required,
    kind: q.kind,
    options: q.options,
    profile: fields[i]?.profile ?? null,
    text: fields[i]?.profile ? null : (fields[i]?.text ?? ""),
  }));
}

/** The owned test form gets fixed sample values, never values from an authenticated profile. */
export function demoFields(form: ParsedForm, locale: unknown): FieldMap[] {
  const samples = new Map([
    ["entry.2033044290", { title: "First name", text: locale === "ja" ? "デモ" : "Demo" }],
    ["entry.1061714046", { title: "Last name", text: locale === "ja" ? "フォームボルト" : "FormVault" }],
    ["entry.1822692367", { title: "Why do you want to join?", text: "FormVault sample submission" }],
  ]);
  const fields = form.questions.map((q) => {
    const sample = samples.get(q.entry);
    const text = q.kind === "text" && q.title === sample?.title ? sample.text : "";
    if (q.required && !text) throw new HttpError(409, "demo_unavailable");
    return { entry: q.entry, text };
  });
  if (form.formId !== DEMO_FORM_ID || fields.filter((f) => f.text).length < 2) {
    throw new HttpError(409, "demo_unavailable");
  }
  return fields;
}

/**
 * Answers the user typed on the confirmation screen for questions with no profile field.
 * They replace the draft text of those questions only; a profile-mapped question is never overridden.
 */
export function applyAnswers(fields: FieldMap[], answers: unknown): FieldMap[] {
  if (!answers || typeof answers !== "object") return fields;
  const a = answers as Record<string, unknown>;
  return fields.map((f) => {
    const v = a[f.entry];
    if (f.profile || typeof v !== "string") return f;
    return { entry: f.entry, text: v.slice(0, 2000) };
  });
}

/** Name claims of a Google ID token → T3N profile fields. The token itself was verified by the T3N node. */
export function profileFromIdToken(idToken: string): Record<string, string> {
  try {
    const c = JSON.parse(Buffer.from(idToken.split(".")[1] ?? "", "base64url").toString("utf8"));
    const out: Record<string, string> = {};
    if (typeof c.given_name === "string" && c.given_name) out.first_name = c.given_name;
    if (typeof c.family_name === "string" && c.family_name) out.last_name = c.family_name;
    if (!out.first_name && typeof c.name === "string" && c.name) out.first_name = c.name;
    return out;
  } catch {
    return {};
  }
}

export function rateLimitLogin(email: string, ip: string, now = Date.now()) {
  const last = lastLoginByEmail.get(email);
  if (last && now - last < EMAIL_GAP) throw new HttpError(429, "wait_email");
  const recent = (loginsByIp.get(ip) ?? []).filter((t) => now - t < 60 * 60 * 1000);
  if (recent.length >= IP_LIMIT) throw new HttpError(429, "wait_ip");
  recent.push(now);
  loginsByIp.set(ip, recent);
  lastLoginByEmail.set(email, now);
}

/**
 * Drop idle sessions and the rate-limit records. The privacy page (web/privacy.html) promises that an email
 * address or IP kept for rate limiting is forgotten within an hour, so keep both maps no longer than that.
 */
export function sweep(now = Date.now()) {
  for (const [id, s] of sessions) if (now - s.seen > SESSION_TTL) sessions.delete(id);
  for (const [email, t] of lastLoginByEmail) if (now - t >= EMAIL_GAP) lastLoginByEmail.delete(email);
  for (const [ip, ts] of loginsByIp) {
    const recent = ts.filter((t) => now - t < 60 * 60 * 1000);
    if (recent.length) loginsByIp.set(ip, recent);
    else loginsByIp.delete(ip);
  }
}

/** Sizes of the in-memory maps (for tests and /api/health). */
export const memoryCounts = () => ({ sessions: sessions.size, emails: lastLoginByEmail.size, ips: loginsByIp.size });

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (body.length > 20_000) throw new HttpError(413, "too_large");
  }
  if (!body) return {};
  try {
    return JSON.parse(body);
  } catch {
    throw new HttpError(400, "bad_json");
  }
}

function session(req: IncomingMessage): Session {
  const id = String(req.headers["x-fv-session"] ?? "");
  const s = sessions.get(id);
  if (!s) throw new HttpError(401, "no_session");
  s.seen = Date.now();
  return s;
}
const loggedIn = (s: Session) => {
  if (!s.client || !s.did) throw new HttpError(401, "not_logged_in");
  return s.client;
};

const withTimeout = <T>(p: Promise<T>, ms: number) =>
  Promise.race([p, new Promise<never>((_, rej) => setTimeout(() => rej(new HttpError(504, "timeout")), ms))]);

async function route(req: IncomingMessage, path: string, ip: string): Promise<unknown> {
  if (req.method === "GET" && path === "/api/health") return { ok: true, sessions: sessions.size };
  if (req.method !== "POST") throw new HttpError(404, "not_found");
  const body = await readJson(req);

  if (path === "/api/login") {
    const email = String(body.email ?? "").trim().toLowerCase();
    if (!EMAIL.test(email)) throw new HttpError(400, "bad_email");
    rateLimitLogin(email, ip);
    const id = randomUUID();
    const s: Session = { email, seen: Date.now() };
    const code = new Promise<string>((res, rej) => {
      s.otp = res;
      setTimeout(() => rej(new Error("code not entered in time")), OTP_WAIT);
    });
    s.login = (async () => {
      const u = await userSession(email, () => code, body.locale === "ja" ? "ja" : "en");
      const sponsored = await sponsorUser(u.client, u.did, email);
      await grantFormVault(u.client, u.did, sponsored > 0);
      s.client = u.client;
      s.did = u.did;
    })().catch((e: Error) => {
      s.error = e.message;
      console.error(new Date().toISOString(), "login failed:", e.message);
    });
    sessions.set(id, s);
    console.log(new Date().toISOString(), "login started");
    return { session: id };
  }

  if (path === "/api/google/start") {
    // No email is sent on this path, but keep a per-IP cap so nobody can pile up T3N handshakes.
    rateLimitLogin(`google:${randomUUID()}`, ip);
    const id = randomUUID();
    const s: Session = { email: "", seen: Date.now() };
    let gotNonce!: (n: string) => void;
    const nonce = new Promise<string>((res) => (gotNonce = res));
    const token = new Promise<string>((res, rej) => {
      s.otp = res; // reused: resolves with the Google ID token instead of an OTP
      setTimeout(() => rej(new Error("Google sign-in not finished in time")), OTP_WAIT);
    });
    s.login = (async () => {
      const u = await googleSession((n) => {
        gotNonce(n);
        return token;
      });
      await sponsorUser(u.client, u.did);
      await grantFormVault(u.client, u.did);
      s.client = u.client;
      s.did = u.did;
    })().catch((e: Error) => {
      s.error = e.message;
      gotNonce("");
      console.error(new Date().toISOString(), "google login failed:", e.message);
    });
    sessions.set(id, s);
    const n = await withTimeout(nonce, 30_000);
    if (!n) throw new HttpError(502, `login_failed: ${s.error ?? "no nonce"}`);
    return { session: id, nonce: n };
  }

  const s = session(req);

  if (path === "/api/google/finish") {
    const idToken = String(body.idToken ?? "");
    if (idToken.split(".").length !== 3) throw new HttpError(400, "bad_token");
    if (!s.otp) throw new HttpError(409, "code_already_used");
    s.otp(idToken);
    s.otp = undefined;
    await withTimeout(s.login!, 90_000);
    if (s.error || !s.did) throw new HttpError(400, `login_failed: ${s.error ?? "unknown"}`);
    // Put the Google name into the user's own T3N profile so {{profile.first_name}} etc. resolve without typing.
    const profile = profileFromIdToken(idToken);
    let saved = 0;
    if (Object.keys(profile).length) {
      saved = await s
        .client!.submitUserInput({ profile })
        .then(() => Object.keys(profile).length)
        .catch((e: Error) => {
          console.error(new Date().toISOString(), "profile from google failed:", e.message);
          return 0;
        });
    }
    console.log(new Date().toISOString(), "google login ok");
    return { did: s.did, profileSaved: saved };
  }

  if (path === "/api/otp") {
    const code = String(body.code ?? "").trim();
    if (!/^\d{4,8}$/.test(code)) throw new HttpError(400, "bad_code");
    if (!s.otp) throw new HttpError(409, "code_already_used");
    s.otp(code);
    s.otp = undefined;
    await withTimeout(s.login!, 90_000);
    if (s.error || !s.did) throw new HttpError(400, `login_failed: ${s.error ?? "unknown"}`);
    console.log(new Date().toISOString(), "login ok");
    return { did: s.did };
  }

  if (path === "/api/profile") {
    const client = loggedIn(s);
    const profile = cleanProfile(body.profile);
    if (!Object.keys(profile).length) throw new HttpError(400, "empty_profile");
    const r = await client.submitUserInput({ profile });
    return { saved: Object.keys(profile).length, refused: r.refusedFields ?? [] };
  }

  if (path === "/api/plan" || path === "/api/demo") {
    loggedIn(s);
    const demo = path === "/api/demo";
    const url = demo ? DEMO_FORM_URL : String(body.url ?? "").trim();
    if (!formIdFromUrl(url)) throw new HttpError(400, "bad_form_url");
    s.pending = undefined;
    const form = await fetchForm(url).catch((e: Error) => {
      throw new HttpError(400, `form_unreadable: ${e.message}`);
    });
    const fields = demo ? demoFields(form, body.locale) : await llmMap(form.questions);
    const id = randomUUID();
    s.pending = { id, form, fields, demo };
    return { id, title: form.title, rows: planRows(form, fields), ...(demo ? { url } : {}) };
  }

  if (path === "/api/send") {
    const client = loggedIn(s);
    if (!s.pending) throw new HttpError(409, "no_plan");
    if ((s.pending.demo || body.id !== undefined) && body.id !== s.pending.id) {
      throw new HttpError(409, "no_plan");
    }
    const { form, demo } = s.pending;
    const fields = demo ? s.pending.fields : applyAnswers(s.pending.fields, body.answers);
    const missing = form.questions.filter((q, i) => q.required && !fields[i]?.profile && !fields[i]?.text?.trim());
    if (missing.length) throw new HttpError(400, `answer_required: ${missing.map((q) => q.title).join(" / ")}`);
    s.pending = undefined;
    const req2 = new Set(form.questions.filter((q) => q.required).map((q) => q.entry));
    const r = await sendForm(client, form.formId, fields, (e) => req2.has(e)).catch((e: Error) => {
      throw new HttpError(400, `not_sent: ${e.message}`);
    });
    console.log(new Date().toISOString(), "form sent", r.accepted ? "accepted" : r.status);
    return { title: form.title, ...r };
  }

  if (path === "/api/forget") {
    if (s.client && s.did) await revokeFormVault(s.client, s.did).catch(() => {});
    sessions.delete(String(req.headers["x-fv-session"]));
    return { ok: true };
  }

  throw new HttpError(404, "not_found");
}

function send(res: ServerResponse, origin: string | undefined, status: number, data: unknown) {
  const h: Record<string, string> = { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
  if (origin && ORIGINS.includes(origin)) {
    h["access-control-allow-origin"] = origin;
    h["access-control-allow-headers"] = "content-type, x-fv-session";
    h["access-control-allow-methods"] = "GET, POST, OPTIONS";
    h["vary"] = "origin";
  }
  res.writeHead(status, h).end(status === 204 ? undefined : JSON.stringify(data));
}

export function startServer(port = PORT) {
  setInterval(sweep, 5 * 60 * 1000).unref();
  const server = createServer(async (req, res) => {
    const origin = req.headers.origin;
    if (req.method === "OPTIONS") return send(res, origin, 204, null);
    const path = new URL(req.url ?? "/", "http://x").pathname;
    const ip = String(req.headers["cf-connecting-ip"] ?? req.socket.remoteAddress ?? "");
    try {
      send(res, origin, 200, await route(req, path, ip));
    } catch (e) {
      const status = e instanceof HttpError ? e.status : 500;
      if (status === 500) console.error(new Date().toISOString(), "error:", (e as Error).message);
      send(res, origin, status, { error: (e as Error).message });
    }
  });
  server.listen(port, "127.0.0.1", () => console.log(`FormVault web API on http://127.0.0.1:${port}`));
  return server;
}

process.on("unhandledRejection", (e) => console.error(new Date().toISOString(), "unhandled:", e));
if (process.argv[1]?.replace(/\\/g, "/").endsWith("src/web.ts")) startServer();
