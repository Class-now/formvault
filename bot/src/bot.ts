// FormVault Telegram bot.
//   /start           → explain, ask for email
//   <email>          → T3N email-OTP login (the user's own DID), then /profile
//   /profile k=v ... → saved to the user's T3N profile (submitUserInput); never stored here
//   <form url>       → read questions, map them to profile fields (Claude sees questions only), show the plan
//   [Send] button    → map-form + submit-form in the TEE; placeholders resolved in the enclave
//   /stats  /forget
import { Bot, InlineKeyboard, type Context } from "grammy";
import type { T3nClient } from "@terminal3/t3n-sdk";
import { fetchForm, formIdFromUrl, type ParsedForm } from "./forms.ts";
import { llmMap, PROFILE_FIELDS, type FieldMap } from "./mapper.ts";
import { callContract, grantFormVault, revokeFormVault, sendForm, sponsorUser, userSession } from "./t3n.ts";

const token = process.env.TELEGRAM_BOT_TOKEN;
if (!token) throw new Error("set TELEGRAM_BOT_TOKEN");

interface Chat {
  client?: T3nClient;
  did?: string;
  otp?: (code: string) => void;
  pending?: { form: ParsedForm; fields: FieldMap[] };
}
// In memory only: sessions and DIDs, never profile values. A restart just asks for login again.
const chats = new Map<number, Chat>();
const chat = (ctx: Context) => {
  const id = ctx.chat!.id;
  if (!chats.has(id)) chats.set(id, {});
  return chats.get(id)!;
};

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PROFILE_KEYS = new Set<string>(PROFILE_FIELDS.filter((f) => !f.includes(".")));

const bot = new Bot(token);

bot.command("start", (ctx) =>
  ctx.reply(
    "FormVault fills Google Forms for you without ever seeing your personal data.\n\n" +
      "Your name, phone and address live in your own Terminal 3 (T3N) identity, inside a TEE. " +
      "I only write placeholders like {{profile.first_name}}; the enclave swaps in the real value when it posts the form.\n\n" +
      "1) Send me your email to log in (you'll get a one-time code).\n" +
      "2) /profile first_name=Ada last_name=Lovelace phone_number=+44...\n" +
      "3) Paste a docs.google.com/forms link.",
  ),
);

bot.command("profile", async (ctx) => {
  const c = chat(ctx);
  if (!c.client) return ctx.reply("Log in first: send me your email.");
  const profile: Record<string, string> = {};
  for (const m of (ctx.match ?? "").matchAll(/(\w+)=("[^"]*"|\S+)/g)) {
    if (PROFILE_KEYS.has(m[1])) profile[m[1]] = m[2].replace(/^"|"$/g, "");
  }
  if (Object.keys(profile).length === 0) return ctx.reply(`Usage: /profile key=value …\nKeys: ${[...PROFILE_KEYS].join(", ")}`);
  await ctx.deleteMessage().catch(() => {}); // don't leave PII in the chat history
  const r = await c.client.submitUserInput({ profile });
  const refused = r.refusedFields?.length ? ` (refused: ${r.refusedFields.join(", ")})` : "";
  return ctx.reply(`Saved ${Object.keys(profile).length} field(s) to your T3N profile${refused}. I deleted your message.`);
});

bot.command("stats", async (ctx) => {
  const c = chat(ctx);
  if (!c.client) return ctx.reply("Log in first: send me your email.");
  const s = await callContract<{ users: number; submissions: number }>(c.client, "stats", {});
  return ctx.reply(`FormVault so far: ${s.users} users, ${s.submissions} forms sent.`);
});

bot.command("forget", async (ctx) => {
  const c = chat(ctx);
  if (c.client) await revokeFormVault(c.client, c.did!).catch(() => {});
  chats.delete(ctx.chat.id);
  return ctx.reply("Revoked FormVault's access to your profile and logged you out.");
});

bot.callbackQuery("send", async (ctx) => {
  const c = chat(ctx);
  await ctx.answerCallbackQuery();
  if (!c.client || !c.pending) return ctx.reply("Nothing to send. Paste a form link first.");
  const { form, fields } = c.pending;
  c.pending = undefined;
  try {
    const req = new Set(form.questions.filter((q) => q.required).map((q) => q.entry));
    const r = await sendForm(c.client, form.formId, fields, (e) => req.has(e));
    const note = r.skipped.length ? `\n(Left blank — not in your T3N profile: ${r.skipped.join(", ")}. Add with /profile.)` : "";
    return ctx.reply((r.accepted ? `✅ Sent "${form.title}". Your data never left the enclave.` : `Google answered HTTP ${r.status}.`) + note);
  } catch (e) {
    return ctx.reply(`Not sent: ${(e as Error).message}`);
  }
});

bot.callbackQuery("cancel", async (ctx) => {
  chat(ctx).pending = undefined;
  await ctx.answerCallbackQuery();
  return ctx.reply("Cancelled.");
});

bot.on("message:text", async (ctx) => {
  const c = chat(ctx);
  const text = ctx.message.text.trim();

  if (c.otp && /^\d{4,8}$/.test(text)) {
    c.otp(text);
    c.otp = undefined;
    return;
  }

  if (EMAIL.test(text)) {
    const code = new Promise<string>((res) => (c.otp = res));
    await ctx.reply("I asked T3N to email you a code. Send it here.");
    // Don't await the login here: grammY handles updates one at a time, so awaiting would block
    // the OTP message itself (deadlock; with nothing else pending, node exited with code 0).
    void (async () => {
      try {
        const s = await userSession(text, () => code, ctx.from?.language_code ?? "en");
        c.client = s.client;
        c.did = s.did;
        await sponsorUser(s.client, s.did);
        await grantFormVault(s.client, s.did);
        await ctx.reply(`Logged in as ${s.did}.\nNow /profile key=value … or paste a form link.`);
      } catch (e) {
        c.otp = undefined;
        await ctx.reply(`Login failed: ${(e as Error).message}`).catch(() => {});
      }
    })();
    return;
  }

  if (formIdFromUrl(text)) {
    if (!c.client) return ctx.reply("Log in first: send me your email.");
    const form = await fetchForm(text).catch((e: Error) => e);
    if (form instanceof Error) return ctx.reply(form.message);
    const fields = await llmMap(form.questions);
    c.pending = { form, fields };
    const lines = form.questions.map((q, i) => {
      const f = fields[i];
      return `• ${q.title}${q.required ? " *" : ""}\n   → ${f.profile ? `{{profile.${f.profile}}}` : f.text ? `"${f.text}"` : "(left blank)"}`;
    });
    return ctx.reply(`"${form.title}"\n\n${lines.join("\n")}\n\nValues in {{…}} are filled inside the T3N enclave.`, {
      reply_markup: new InlineKeyboard().text("Send", "send").text("Cancel", "cancel"),
    });
  }

  return ctx.reply("Send your email to log in, or paste a Google Forms link.");
});

bot.catch((err) => console.error("bot error:", err.error));
// A network blip (ETIMEDOUT on setMyCommands 11-22, a silent exit after 11-24) used to end the process;
// log it and keep polling instead.
process.on("unhandledRejection", (e) => console.error(new Date().toISOString(), "unhandled:", e));
try {
  await bot.api.setMyCommands([
    { command: "start", description: "How FormVault works" },
    { command: "profile", description: "Save fields to your T3N profile" },
    { command: "stats", description: "Public usage counters" },
    { command: "forget", description: "Revoke access and log out" },
  ]);
} catch (e) {
  console.error(new Date().toISOString(), "setMyCommands failed:", (e as Error).message);
}
console.log("FormVault bot running");
for (;;) {
  try {
    await bot.start();
  } catch (e) {
    console.error(new Date().toISOString(), "polling stopped:", (e as Error).message);
  }
  await new Promise((r) => setTimeout(r, 30_000));
}
