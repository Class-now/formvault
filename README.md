# FormVault

**Fill Google Forms from your Terminal 3 vault in a browser or on Telegram. Saved profile values are inserted inside the enclave.**

Built on the Terminal 3 Network (T3N) for the T3 Build+Scale Agent Micro Grant.

Try the [web app](https://class-now.github.io/formvault/app/?lang=en) or [@FormVaultT3Bot](https://t.me/FormVaultT3Bot) on Telegram. Sign in with a one-time email code. FormVault sponsors the starter T3N credits.

## Usage at a glance

The [live usage dashboard](https://class-now.github.io/formvault/) reads the contract's `stats` function on T3N testnet. It publishes a snapshot every six hours. The [snapshot history](https://class-now.github.io/formvault/history.json) includes UTC timestamps and aggregate counts. Test runs are included.

| Metric | Where it comes from |
|---|---|
| Unique user DIDs | `stats.users` counts DIDs that have mapped or sent at least one form |
| Forms submitted | `stats.submissions` counts `submit-form` calls the contract marked accepted |

Contract calls spend credits from each user DID, which FormVault funds through `fundAgent`. The public dashboard shows DID and submission counts. It does not report credits consumed per DID.

## T3N features it uses

| Feature | What FormVault does with it |
|---|---|
| `http-with-placeholders` | The enclave swaps `{{profile.*}}` for the user's real values just before the request leaves |
| Email-OTP DIDs | Each user (web or Telegram) gets their own DID; the profile lives there, not with us |
| Member delegation | Scoped to the `submit-form` function and the form host only; `/forget` revokes it |
| Organisations + `fundAgent` | New users join the FormVault organisation and get starter credits, so there is no wallet step |
| Tenant KV maps | `forms` stores question→field maps (never answers); `stats` holds the public counters |

## The problem

Every week we type the same name, email, phone number and address into sign-up forms: club events, seminar registrations, surveys, giveaways. An AI agent could do this for us, but handing an agent your PII means it lands in prompts, logs and some bot operator's database.

## How FormVault solves it

FormVault splits the job in two:

| Who | Sees | Does |
|---|---|---|
| The mapping model (Claude) | The form's **questions and options** | Maps questions to profile fields and suggests answers where applicable |
| Your T3N identity (TEE) | Your **profile values** | Stores them in your own DID; substitutes them into the request inside the enclave |

The agent writes placeholders such as `{{profile.first_name}}` into the form body. The `formvault` TEE contract resolves those placeholders **inside the enclave** through `http-with-placeholders`. The web API handles values when you first save them in the vault, and handles answers you type on the confirmation screen. The mapping model receives only the questions and options.

```
You ──/profile──▶ T3N profile (your DID, in TEE)
You ──form URL──▶ Bot ──questions only──▶ Claude ──▶ field map
                  Bot ──map-form / submit-form──▶ z:<tenant>:formvault (TEE)
                                                   └─ POST docs.google.com/.../formResponse
                                                      entry.N={{profile.*}} → resolved in enclave
```

## Using it

On the web, sign in with the Terminal 3 email code. Select **Try the test form**, review the destination and sample answers, then select **Send sample answers**. The test form receives the displayed sample answers. Signing in is the only step that requires your email.

To fill a public Google Form, open **Use another Google Form**, paste its link, and review the mapped fields and any answers before selecting **Send it**. **Profile settings (optional)** lets you save fields for automatic filling. Use **Revoke access and log out** to remove the delegation.

The app supports public forms that allow responses without a Google account.

On Telegram:

1. Open the bot on Telegram and send `/start`.
2. Send your email. You get a one-time code from T3N; reply with it. This creates (or reopens) **your own** T3N DID.
3. Save your profile once: `/profile first_name=Aiko last_name=Sato phone_number=+81...`. The message is deleted from the chat right after it is stored in T3N.
4. Paste any public Google Form link. FormVault shows you which question will be filled from which profile field, and its draft for the rest.
5. Press **Send**. The enclave submits the form.
6. `/stats` shows how many forms you have sent; `/forget` revokes the bot's delegation on your DID.

## Privacy model

The full policy for users (Japanese and English, including the Google sign-in data and the Google API Services User Data Policy statement) is [`web/privacy.html`](web/privacy.html), published at https://class-now.github.io/formvault/app/privacy.html .

- The bot and the web API keep sessions in memory. Saved profile values are kept in T3N, and the web API clears expired email and IP rate-limit records (`sweep` in `bot/src/web.ts`).
- The web API limits sign-in codes to one per email per 10 minutes and six per IP per hour, so it cannot be used to flood an inbox.
- Claude receives the question titles and options, never your answers.
- Each user grants FormVault a **member delegation** limited to the `submit-form` function and the `docs.google.com` host. Revoke it at any time with `/forget`.
- The contract builds the target URL itself from the form id, so it can only ever post to `https://docs.google.com/forms/d/e/<id>/formResponse`.
- Relay mode (build option `FORMVAULT_RELAY_URL`): T3N's placeholder host currently parses the resolved body as JSON, and Google Forms only accepts form-urlencoded posts. In relay mode, the enclave sends the answers as JSON to a small Google Apps Script (`relay/Code.gs`, about 50 lines, no storage or logging), which forwards them to the same `formResponse` URL. The agent and the bot still never see a value. The only extra hop is a script that runs on Google, the same company as the destination, and its source is in this repository. The delegation then allows `script.google.com` and `script.googleusercontent.com` instead of `docs.google.com`.

## Repository layout

| Path | What |
|---|---|
| `contract/` | Rust TEE contract (`wasm32-wasip2`). `map-form` saves the question→field map in KV; `submit-form` builds the body with placeholders and posts it; `stats` counts submissions |
| `bot/src/forms.ts` | Reads a public form's questions from `FB_PUBLIC_LOAD_DATA_` |
| `bot/src/mapper.ts` | Question → profile field mapping (Claude with JSON schema output; rule-based fallback without an API key) |
| `bot/src/t3n.ts` | T3N SDK wrapper: operator session, per-user email-OTP session, delegation, contract calls |
| `bot/src/setup.ts` | One-time tenant setup: claim tenant, create KV maps, register the contract |
| `bot/src/bot.ts` | The grammY Telegram bot |
| `bot/src/web.ts` | The same agent as a small JSON API for the web page (`npm run web`) |
| `web/index.html` | The static web page (served from GitHub Pages; it finds the API through `api.json`) |
| `bot/run-web.ps1` | Keeps the web API and a Cloudflare tunnel up and publishes the tunnel URL to `api.json` |

## Run it yourself

```bash
# contract
cd contract
cargo build --release --target wasm32-wasip2
cargo test

# bot
cd ../bot
npm ci
npm test                     # form parser and mapper tests
T3N_API_KEY=... npm run setup   # registers the contract on your tenant
TELEGRAM_BOT_TOKEN=... T3N_API_KEY=... ANTHROPIC_API_KEY=... npm start
T3N_API_KEY=... FORMVAULT_WEB_ORIGINS=http://localhost:8788 npm run web   # web API on 127.0.0.1:8787
```

`ANTHROPIC_API_KEY` is optional; without it FormVault uses the rule-based mapper. To use relay mode, deploy `relay/Code.gs` as an Apps Script web app and set the same `FORMVAULT_RELAY_URL` both when you build the contract and when you start the bot.

## Why T3N

The whole point of an agent is to act for you; the whole risk is that it then knows everything about you. Placeholders resolved in a TEE let the agent act on data it cannot read. FormVault is the smallest everyday use of that idea we could think of, and one that anyone with a Telegram account can try in a minute.

## License

MIT
