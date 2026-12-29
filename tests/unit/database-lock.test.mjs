// Nothing in the published rules may be open to someone who isn't signed in
// as the family, and the scheduled jobs' signature is one Google accepts.
import { readFileSync } from "node:fs";
import { generateKeyPairSync, createVerify } from "node:crypto";
import { accessHeaders } from "../../notify/access.js";
import { OWNER, MEMBERS } from "../../family.js";
import { check, report } from "../helpers/serve.mjs";

const rules = readFileSync(new URL("../../firestore.rules", import.meta.url), "utf8").replace(/\/\/.*$/gm, "");
const allows = rules.match(/allow [^;]+;/g);
const outside = rules.replace(/match \/(submissions|devices)\/[^]*?\n    }\n/g, "").match(/allow [^;]+;/g);
check("every rule asks for a family login", allows.length > 20 && allows.every((rule) => /: if (((isFamily|isOwner|isSender|sentThis)\(\)( && [^]*)?)|false);$/.test(rule)));
check("only the owner's login changes a record", outside.length > 15 && outside.every((rule) => (/^allow read:/.test(rule) ? /if isFamily\(\);$/ : /: if (isOwner\(\)( && [^|]*(\([^]*)?)?|false);$/).test(rule)));
const uids = (name) => [...rules.match(new RegExp(`function ${name}\\(\\) \\{[^}]*\\}`))[0].matchAll(/'(\w{28})'/g)].map((m) => m[1]).join();
check("the app and the rules agree on who's who", uids("isOwner") === OWNER && uids("isFamily") === MEMBERS.join());
check("only named accounts get in, not just anyone signed in", (rules.match(/request\.auth != null && request\.auth\.uid in \[\s*'\w{28}'(,\s*'\w{28}')*\s*\]/g) || []).length === 2);

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const key = { client_email: "job@example.iam.gserviceaccount.com", private_key_id: "k1", private_key: privateKey.export({ type: "pkcs8", format: "pem" }) };
const token = accessHeaders(JSON.stringify(key), 1_800_000_000_000).authorization.replace("Bearer ", "");
const [header, claims, signature] = token.split(".");
const read = (part) => JSON.parse(Buffer.from(part, "base64url"));
check("signed with the account's key", createVerify("RSA-SHA256").update(`${header}.${claims}`).verify(publicKey, signature, "base64url") && read(header).kid === "k1");
check("for Firestore only, for an hour", read(claims).aud === "https://firestore.googleapis.com/" && read(claims).exp - read(claims).iat === 3600);
check("without a key, nothing is added", Object.keys(accessHeaders("")).length === 0);
const complaint = (() => { try { accessHeaders('{"private_key": "SECRET'); } catch (err) { return err.message; } })();
check("a half-pasted key is explained without repeating it", /whole key file/.test(complaint) && !/SECRET/.test(complaint));

report();
