// Probe: what does the sandbox node say when an OIDC (Google) login gets a token it cannot verify?
// Prints the nonce shape and the node's error, to learn which audience / provider it expects.
import { T3nClient, createOidcAuthInput, fetchTrustedManifest, loadWasmComponent, setEnvironment } from "@terminal3/t3n-sdk";

setEnvironment("sandbox");
const b64 = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
for (const provider of process.argv.slice(2).length ? process.argv.slice(2) : ["google"]) {
  const client = new T3nClient({ trustAnchor: await fetchTrustedManifest("sandbox"), wasmComponent: await loadWasmComponent() });
  await client.handshake();
  try {
    await client.authenticate(
      createOidcAuthInput({
        provider,
        getIdToken: async (nonce) => {
          console.log(provider, "nonce:", nonce);
          const now = Math.floor(Date.now() / 1000);
          return `${b64({ alg: "RS256", kid: "x", typ: "JWT" })}.${b64({ iss: "https://accounts.google.com", aud: "probe.apps.googleusercontent.com", sub: "1", email: "probe@example.com", email_verified: true, nonce, iat: now, exp: now + 600 })}.c2ln`;
        },
      }),
    );
    console.log(provider, "unexpected success");
  } catch (e) {
    console.log(provider, "error:", (e as Error).message);
  }
}
