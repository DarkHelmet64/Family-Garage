// How the scheduled jobs reach the database once it's locked to the family
// login: a Firebase service account, whose key is kept as a GitHub secret.
// Without one, requests go in unsigned, as they did before there was a lock.
import { createSign } from "node:crypto";

const base64url = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

export function accessHeaders(secret = process.env.FIREBASE_SERVICE_ACCOUNT, now = Date.now()) {
  if (!secret?.trim()) return {};
  let account;
  try {
    account = JSON.parse(secret);
  } catch {
    // Never the parse error itself: it quotes what it was given.
    throw new Error("The FIREBASE_SERVICE_ACCOUNT secret isn't the whole key file. Paste everything in it, from { to }.");
  }
  if (!account.client_email || !account.private_key) throw new Error("The FIREBASE_SERVICE_ACCOUNT secret isn't a service account key.");
  const issued = Math.floor(now / 1000);
  const unsigned = `${base64url({ alg: "RS256", typ: "JWT", kid: account.private_key_id })}.${base64url({
    iss: account.client_email,
    sub: account.client_email,
    aud: "https://firestore.googleapis.com/",
    iat: issued,
    exp: issued + 3600,
  })}`;
  const signature = createSign("RSA-SHA256").update(unsigned).sign(account.private_key, "base64url");
  return { authorization: `Bearer ${unsigned}.${signature}` };
}
