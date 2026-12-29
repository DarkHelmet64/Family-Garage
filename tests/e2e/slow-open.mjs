// A tap answers at once even when the database doesn't: something shows, more
// taps don't pile up, and nothing opens later over a page moved on to.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { fileURLToPath } from "node:url";

const { page, base, errors, close } = await launchApp(fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url)));
page.setDefaultTimeout(6000);
// Reachable directly, so the app knows to restart its own connection.
await page.route("https://firestore.googleapis.com/**", (route) =>
  route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "{}" })
);
const overlays = () => page.locator(".overlay").count();
const goToTab = (tab) => page.evaluate((tab) => document.querySelector(`#tabs [data-tab="${tab}"]`).click(), tab);
const newService = '[data-act="garage-service"]';
const tapThrice = () => page.evaluate((s) => { for (let i = 0; i < 3; i++) document.querySelector(s)?.click(); }, newService);
const silent = (copy) => page.evaluate((copy) => { window.__serverSilent = true; window.__noLocalCopy = !copy; }, copy);
await page.goto(base);
await page.waitForSelector(".vehicle-card");

// Nothing on the device either: the Service page itself is still waiting.
await silent(false);
await goToTab("service");
await tapThrice();
await page.waitForTimeout(500);
check("a tap shows it's opening, once, however many taps", (await overlays()) === 1 && /Opening/.test(await page.textContent(".overlay")));
await goToTab("inventory");
await page.waitForFunction(() => window.__restarts > 0, null, { timeout: 9000 });
await page.waitForTimeout(800);
check("moving to another page leaves no pop-up behind to turn up there", (await overlays()) === 0);

// Cancelling, then trying again once it answers.
await silent(false);
await goToTab("service");
await tapThrice();
await page.click(".overlay [data-cancel]");
check("it can be cancelled", (await overlays()) === 0);
await page.waitForSelector("#due-list .plan-row", { timeout: 9000 });
check("and nothing opens by itself afterwards", (await overlays()) === 0);
await tapThrice();
await page.waitForSelector(".picker-option");
check("three quick taps open one pop-up", (await overlays()) === 1);

// The connection dies with the page already drawn, and a copy on the device.
await silent(true);
const started = Date.now();
await page.click(".picker-option >> nth=0");
await page.click('.picker-option[data-value="plan"]');
await page.waitForSelector("#form-submit");
check("with a dead connection the sheet opens from the device's own copy within 3 seconds", Date.now() - started < 3000);

check("no page errors", errors.length === 0);
await close();
report(errors);
