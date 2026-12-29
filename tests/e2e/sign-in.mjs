// The family login: asked for once, remembered, and nothing shown without it.
// While the database is still open to anyone there's a way past; once it's
// locked there isn't.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { fileURLToPath } from "node:url";

const { page, base, errors, close } = await launchApp(fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url)));
let answer = 403;
await page.route("https://firestore.googleapis.com/**", (route) =>
  route.fulfill({ status: answer, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "{}" })
);
const loaded = (text) => page.waitForFunction((text) => document.getElementById("app").innerText.includes(text), text, { timeout: 5000 }).then(() => true, () => false);

await page.goto(base);
await page.evaluate(() => localStorage.setItem("test-signed-out", "1"));

// Locked: every page asks, and reads nothing first.
for (const address of ["", "?service", "?parts", "?history", "?vehicle=v1"]) {
  await page.goto(base + address);
  await page.waitForSelector("#sign-in-form");
  const reads = await page.evaluate(() => Object.keys(window.__reads.getDocs).length + Object.keys(window.__reads.onSnapshot).length);
  check(`${address || "the garage"} asks for the login and reads nothing`, reads === 0 && !(await page.locator("#tabs").count()));
}
await page.waitForTimeout(300);
check("locked, there's no way round it", !(await page.locator("#sign-in-skip").isVisible()));
check("a password manager can fill it in", (await page.getAttribute("#sign-in-email", "autocomplete")) === "username" && (await page.getAttribute("#sign-in-password", "autocomplete")) === "current-password");

await page.click("#sign-in-forgot");
check("Forgot password needs the email first", /email first/.test(await page.innerText("#sign-in-error")));
await page.fill("#sign-in-email", "family@example.com");
await page.click("#sign-in-forgot");
check("then sends a reset to it", await page.waitForFunction(() => window.__resetFor === "family@example.com").then(() => true, () => false));

await page.fill("#sign-in-password", "wrong");
await page.click("#sign-in-submit");
await page.waitForFunction(() => /don't match/.test(document.getElementById("sign-in-error").textContent));
check("a wrong password says so, and can be tried again", await page.locator("#sign-in-submit").isEnabled());
await page.fill("#sign-in-password", "correct horse");
await page.click("#sign-in-submit");
check("the right one opens the page that was asked for", (await loaded("Blue Odyssey")) && page.url().endsWith("?vehicle=v1"));

await page.goto(base);
check("it isn't asked for again", (await loaded("Blue Odyssey")) && !(await page.locator("#sign-in-form").count()));

await page.click("#more-btn");
await page.click('.picker-option:has-text("Sign out")');
await page.click("#confirm-ok");
await page.waitForSelector("#sign-in-form");
await page.waitForLoadState("networkidle");
check("signing out asks again", (await page.locator("#sign-in-form").count()) === 1);

// Not locked yet.
answer = 200;
await page.goto(base);
await page.waitForSelector("#sign-in-skip", { state: "visible" });
await page.click("#sign-in-skip");
check("until it's locked, Not now goes on without", await loaded("Blue Odyssey"));
await page.click('#tabs [data-tab="service"]');
check("and stays out of the way", await loaded("Brake pads"));

await close();
// The browser logs each refusal it's meant to get while the database is locked.
report(errors.filter((error) => !/status of 403/.test(error)));
