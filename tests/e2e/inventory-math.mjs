// Every part's history adds up to its count, or the app says it doesn't and
// helps put it right -- through the real screens, on a cabin filter whose
// last purchase was logged but never counted.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { fileURLToPath } from "node:url";

const { page, base, errors, close } = await launchApp(fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url)));
page.setDefaultTimeout(6000);
await page.goto(base);
await page.waitForSelector(".vehicle-card");
await page.evaluate(() => {
  const s = window.__db;
  const buy = (id, on, quantity, more) => ({ id, partId: "cf", partName: "Cabin air filter", kind: "bought", quantity, unit: "each", purchasedOn: on, vendor: "Amazon", totalCents: 2300 * quantity, notes: null, ...more });
  s.parts.push({ id: "cf", name: "Cabin air filter", quantity: 1, unit: "each", stockModel: 2 });
  s.purchases.push(buy("c1", "2026-08-31", 2), buy("c2", "2026-09-30", 1, { change: 1 }), buy("c3", "2026-11-12", 1));
  for (const [v, on] of [["v1", "2026-09-01"], ["v2", "2026-09-04"]])
    s[`vehicles/${v}/services`].push({ id: "cf" + v, title: "Replace cabin air filter", status: "done", servicedOn: on, parts: [{ partId: "cf", name: "Cabin air filter", quantity: 1, unit: "each" }], items: [{ title: "Replace cabin air filter" }] });
  sessionStorage.setItem("family-garage-test-standard", JSON.stringify(s));
});
await page.goto(`${base}?parts`);
const row = page.locator('.part-row[data-id="cf"]');
const part = () => page.evaluate(() => window.__db.parts.find((p) => p.id === "cf").quantity);
const logged = () => page.evaluate(() => window.__db.purchases.filter((p) => p.partId === "cf"));

await row.locator(".count-flag").waitFor();
check("a part that doesn't add up says so on the shelf", /history says 2/.test(await row.textContent()));
await row.locator('[data-act="log-purchase"]').click();
await page.fill("#field-quantity", "1");
await page.click("#form-submit");
await page.waitForFunction(() => window.__db.parts.find((p) => p.id === "cf").quantity === 2);
await page.waitForTimeout(150);
check("logging another keeps the difference in view", /history says 3/.test(await row.textContent()));

await row.locator(".count-flag").click();
await page.waitForSelector(".ledger-gap");
const leaves = () => page.locator(".ledger-row .row-meta:has-text(' left')").allTextContents();
check("its history shows what each thing left, newest first", (await leaves()).join() === ["3 left", "2 left", "1 left", "0 left", "1 left", "2 left"].join());
if (process.env.SHOTS) await page.waitForTimeout(400), await page.screenshot({ path: `${process.env.SHOTS}/ledger.png` });
await page.click("[data-fix-count]");
await page.waitForSelector("#field-counted");
check("counting starts blank, so somebody looks", (await page.inputValue("#field-counted")) === "");
const before = (await logged()).length;
await page.fill("#field-counted", "3");
await page.click("#form-submit");
await page.waitForSelector(".ledger-ok");
check("with 3 there, only the count was wrong: it's 3 now, and nothing's added to the history", (await part()) === 3 && (await logged()).length === before);

// A purchase put right moves the count and the history together.
await page.locator(".ledger-row", { hasText: "Sep 30" }).locator("[data-edit-purchase]").click();
await page.fill("#field-quantity", "2");
await page.fill("#field-price", "44");
await page.click("#form-submit");
await page.waitForFunction(() => window.__db.parts.find((p) => p.id === "cf").quantity === 4);
await page.waitForSelector(".ledger-ok");
const fixed = (await logged()).find((p) => p.id === "c2");
check("editing a purchase moves the count by the difference, and it still adds up", fixed.quantity === 2 && fixed.change === 2 && fixed.totalCents === 4400 && fixed.unitCostCents === 2200);

// Counting something the history can't explain leaves both agreeing.
await page.click("#history-close");
await row.locator(".row-title-text").click();
await page.click('button:text-is("Recount what\'s on the shelf")');
await page.fill("#field-counted", "3");
await page.locator("#form-submit").last().click();
await page.waitForFunction(() => window.__db.parts.find((p) => p.id === "cf").quantity === 3);
await page.locator(".modal #form-cancel").last().click();
check("the flag is gone from the shelf", !(await row.locator(".count-flag").count()));

// What was already there when the app started keeping track.
const starts = page.locator('[data-act="starting-amounts"]');
check("parts with no starting amount are gathered in one line", /no starting amount/.test(await starts.textContent()));
const counts = () => page.evaluate(() => window.__db.parts.map((p) => p.quantity).join());
const was = await counts();
await starts.click();
await page.waitForSelector("#form-submit");
if (process.env.SHOTS) await page.waitForTimeout(400), await page.screenshot({ path: `${process.env.SHOTS}/starts.png` });
await page.click("#form-submit");
await page.waitForFunction(() => window.__db.purchases.some((p) => p.partId === "p2" && p.kind === "start" && p.change === 4));
await page.waitForTimeout(150);
check("adding them changes no counts, and the line goes", (await counts()) === was && !(await starts.count()));

// Leaving before the check has finished: it has nothing left to draw on.
await page.addInitScript(() => { window.__latency = 400; });
await page.goto(`${base}?parts`);
await page.waitForFunction(() => window.__reads?.getDocs.purchases || document.querySelector(".part-row"));
await page.evaluate(() => document.querySelector('#tabs [data-tab="history"]').click());
await page.waitForTimeout(1300);

check("no page errors", errors.length === 0);
await close();
report(errors);
