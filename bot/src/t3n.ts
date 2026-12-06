// T3N session helpers shared by the bot and the setup script.
//   - operator(): the tenant owner's session (ETH key from the claim page) — registers the contract, creates maps
//   - userSession(): one session per Telegram user, logged in by email OTP — every user gets their own DID,
//     and every contract call is charged to that DID (the grant's "usage" metric)
import { setTimeout as delay } from "node:timers/promises";
import {
  T3nClient,
  TenantClient,
  createEmailOtpAuthInput,
  createOidcAuthInput,
  createEthAuthInput,
  eth_get_address,
  fetchTrustedManifest,
  getNodeUrl,
  loadWasmComponent,
  metamask_sign,
  setEnvironment,
} from "@terminal3/t3n-sdk";

export const ENV = (process.env.T3N_ENV ?? "sandbox") as "sandbox" | "production";
export const CONTRACT_TAIL = "formvault";
export const CONTRACT_VERSION = "0.2.2";
export const FORM_HOST = "docs.google.com";
/** With the JSON relay (relay/Code.gs, contract built with FORMVAULT_RELAY_URL) the
 * contract posts to Apps Script, which answers with a 302 to googleusercontent. */
export const RELAY_HOSTS = ["script.google.com", "script.googleusercontent.com"];
export const EGRESS_HOSTS = process.env.FORMVAULT_RELAY_URL ? RELAY_HOSTS : [FORM_HOST];

setEnvironment(ENV);

async function baseClient(handlers?: Extract<ConstructorParameters<typeof T3nClient>[0], { handlers?: unknown }>["handlers"]) {
  const client = new T3nClient({
    trustAnchor: await fetchTrustedManifest(ENV),
    wasmComponent: await loadWasmComponent(),
    handlers,
  });
  await client.handshake();
  return client;
}

/** Tenant owner session. T3N_API_KEY is the private key issued on terminal3.io/claim-page. */
export async function operator() {
  const key = process.env.T3N_API_KEY;
  if (!key) throw new Error("set T3N_API_KEY (the key from terminal3.io/claim-page)");
  const address = eth_get_address(key);
  const client = await baseClient({ EthSign: metamask_sign(address, undefined, key) });
  const did = await client.authenticate(createEthAuthInput(address));
  const tenant = new TenantClient({ environment: ENV, baseUrl: getNodeUrl(), t3n: client, tenantDid: did.toString() });
  return { client, did: did.toString(), tenant };
}

/** Per-user session. `getOtpCode` resolves when the user types the code into the chat. */
export async function userSession(email: string, getOtpCode: () => Promise<string>, locale = "en") {
  const client = await baseClient();
  const did = await client.authenticate(createEmailOtpAuthInput({ email, getOtpCode, locale }));
  return { client, did: did.toString() };
}

/**
 * Per-user session from "Sign in with Google". T3N mints a nonce; `getIdToken(nonce)` resolves with the
 * Google ID token the page obtained with that nonce. The DID is keyed on the Google email, so the same
 * person signing in later by email OTP lands on the same DID.
 */
export async function googleSession(getIdToken: (nonce: string) => Promise<string>) {
  const client = await baseClient();
  const did = await client.authenticate(createOidcAuthInput({ provider: process.env.T3N_OIDC_PROVIDER ?? "google", getIdToken }));
  return { client, did: did.toString() };
}

/** Tenant id (40 hex) of the FormVault operator, published in the README and set in the bot's env. */
export function tenantId(): string {
  const t = process.env.FORMVAULT_TENANT;
  if (!t) throw new Error("set FORMVAULT_TENANT (printed by `npm run setup`)");
  return t.replace(/^did:t3n:/, "");
}

export async function callContract<T>(client: T3nClient, fn: "map-form" | "submit-form" | "stats", input: object): Promise<T> {
  const tid = tenantId();
  const tc = new TenantClient({ environment: ENV, baseUrl: getNodeUrl(), t3n: client, tenantDid: `did:t3n:${tid}` });
  return tc.executeBusinessContract<T>(client, {
    tenant: tid,
    contract: CONTRACT_TAIL,
    functionName: fn,
    input: input as Record<string, unknown>,
  });
}

interface SendField {
  entry: string;
  profile?: string;
  text?: string;
}

/**
 * map-form + submit-form. A profile field the user never saved (e.g. an unverified phone) makes the
 * enclave refuse the whole request; if that field only feeds optional questions, leave them blank and
 * try again. Returns the profile fields that were skipped; a missing field behind a required
 * question is still thrown so the user can /profile it.
 */
export async function sendForm(
  client: T3nClient,
  formId: string,
  fields: SendField[],
  required: (entry: string) => boolean,
): Promise<{ status: number; accepted: boolean; skipped: string[] }> {
  const skipped: string[] = [];
  let cur = fields;
  for (;;) {
    await callContract(client, "map-form", { form_id: formId, fields: cur });
    try {
      const r = await callContract<{ status: number; accepted: boolean }>(client, "submit-form", { form_id: formId });
      return { ...r, skipped };
    } catch (e) {
      const missing = /profile is missing: ([a-z0-9_.]+)/.exec((e as Error).message)?.[1];
      const uses = missing ? cur.filter((f) => f.profile === missing) : [];
      if (!missing || uses.length === 0 || uses.some((f) => required(f.entry))) throw e;
      skipped.push(missing);
      cur = cur.map((f) => (f.profile === missing ? { entry: f.entry, text: "" } : f));
    }
  }
}

/** FormVault's organisation (created by the operator); users join it so the operator can sponsor their credit. */
export function orgDid(): string {
  const o = process.env.FORMVAULT_ORG;
  if (!o) throw new Error("set FORMVAULT_ORG (the operator's FormVault organisation DID)");
  return o.startsWith("did:t3n:") ? o : `did:t3n:${o}`;
}

/** Base units handed to a new user so their first calls don't fail with InsufficientCredit (each call reserves 1e10). */
export const SPONSOR_AMOUNT = Number(process.env.FORMVAULT_SPONSOR ?? 30_000_000_000);

let op: Promise<Awaited<ReturnType<typeof operator>>> | undefined;
/**
 * A fresh email DID starts with zero T3N credit. Attach it to the FormVault organisation and top it
 * up from the organisation's balance (or the operator's, if that is short) when it is low. Usage is still billed to the user's own DID.
 */
export async function sponsorUser(user: T3nClient, userDid: string, verifiedEmail?: string): Promise<number> {
  const bal = await user.getBalance().catch(() => undefined);
  if (bal && Number(bal.available) >= 20_000_000_000) return 0;
  op ??= operator();
  const { client } = await op.catch((e) => {
    op = undefined;
    throw e;
  });
  const org = orgDid();
  try {
    await client.addOrganisationMember(org, userDid);
  } catch (error) {
    if (!verifiedEmail || ENV !== "sandbox" || !(error instanceof Error) ||
        !/user_did [0-9a-f]{40} does not exist/i.test(error.message)) throw error;
    // Email authentication already proved this contact. On the sandbox this
    // initializes the missing user record without another code or any profile fields.
    const registration = await user.otpRequest({ emailChannel: { emailAddress: verifiedEmail } });
    if (registration.status !== undefined) throw new Error("email_profile_verification_required");
    await client.addOrganisationMember(org, userDid);
  }
  const note = "FormVault starter credit";
  try {
    await client.fundAgent(userDid, SPONSOR_AMOUNT, { note, fromOrg: org });
  } catch (e) {
    // Only a source that cannot pay falls through; anything else (timeout, network) may already have moved credit.
    if (!/insufficient/i.test((e as Error).message)) throw e;
    console.error("org balance is short, funding from the operator:", (e as Error).message);
    await client.fundAgent(userDid, SPONSOR_AMOUNT, { note });
  }
  return SPONSOR_AMOUNT;
}

/**
 * Let the FormVault contract resolve this user's `{{profile.*}}` placeholders, but only
 * on submit-form and only toward docs.google.com. Revocable with /forget.
 *
 * The user calls submit-form directly, and T3N resolves a direct call's egress from the
 * caller's own self-grant (docs: "Outbound HTTP calls are authorized by the user, not the
 * contract"), so the user's own DID gets a row too — without it the node answers
 * `egress denied for host docs.google.com`.
 */
export async function grantFormVault(client: T3nClient, userDid: string, waitForCredit = false) {
  const tid = tenantId();
  const row = (grantee: string) => ({
    grantee,
    contract_id: `z:${tid}:${CONTRACT_TAIL}`,
    function: "submit-form",
    scopes: [],
    allowed_hosts: EGRESS_HOSTS,
  });
  const rows = [row(userDid), row(`did:t3n:${tid}`)];
  for (let attempt = 0; ; attempt++) {
    try {
      await client.updateMemberDelegation(rows);
      return;
    } catch (error) {
      // The transfer may have settled on the ledger before the user's session sees it.
      if (!waitForCredit || attempt === 3 || !(error instanceof Error) || !error.message.includes("InsufficientCredit")) {
        throw error;
      }
      await delay(1000 * 2 ** attempt);
    }
  }
}

export async function revokeFormVault(client: T3nClient, userDid: string) {
  const tid = tenantId();
  const contract_id = `z:${tid}:${CONTRACT_TAIL}`;
  await client.removeMemberDelegationGrants([
    { grantee: userDid, contract_id },
    { grantee: `did:t3n:${tid}`, contract_id },
  ]);
}
