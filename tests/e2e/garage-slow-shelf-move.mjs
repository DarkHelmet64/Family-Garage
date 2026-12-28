// The one-time move to physical shelf counts gives a part back what an
// old-style booked job had taken. It used a transaction, and on an iPad one
// left waiting on the server stalled the parts and vehicle pages with it.
// It now makes plain updates, so with transactions that never answer:
//  - the garage, parts and vehicle pages all draw,
//  - every part is moved anyway, give-back included,
//  - and saves and the Garage tab still work.
import path from "node:path";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { launchApp, check, report, startService } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");
// b1 booked the old way, holding 2 qt of p1 -- so p1 has 2 qt to get back,
// and p2 and p3 need only the stamp.
const source = readFileSync(FIXTURE, "utf8").replace(`notes: "fronts squealing",`, `notes: "fronts squealing",\n      reserved: true,`);
if (!source.includes("reserved: true")) throw new Error("fixture rewrite didn't take");
const fixture = path.join(mkdtempSync(path.join(tmpdir(), "garage-")), "hang.mjs");
writeFileSync(fixture, source);

const app = await launchApp(fixture);
const { page, base } = app;
await page.addInitScript(() => {
  window.__txHang = true;
});
const settled = (selector) =>
  page
    .waitForFunction(
      (sel) => {
        const el = document.querySelector(sel);
        return el && !el.querySelector(".loading");
      },
      selector,
      { timeout: 4000 }
    )
    .then(() => true, () => false);

await page.goto(base);
await page.waitForSelector(".vehicle-row");
check("the garage draws Coming Up", await settled("#coming-up-body"));
await page.goto(`${base}?vehicle=v1`);
check("a vehicle page draws", await page.waitForSelector(".hero-figure", { timeout: 4000 }).then(() => true, () => false));

await page.goto(`${base}?parts`);
check("the parts page draws its shelf", await settled("#parts-list"));
await page.waitForTimeout(300);
const stamps = await page.evaluate(() => Object.fromEntries(window.__db.parts.map((p) => [p.id, p.stockModel || 0])));
check("every part is moved without waiting on a transaction", stamps.p1 === 2 && stamps.p2 === 2 && stamps.p3 === 2);
check("…the old booked job's oil back on the shelf, once", (await page.evaluate(() => window.__db.parts.find((p) => p.id === "p1").quantity)) === 10);

await page.click('#tabs a[data-tab="garage"]');
await page.waitForSelector(".vehicle-row", { timeout: 4000 }).catch(() => {});
check("the Garage tab still takes you to the garage", !new URL(page.url()).search && (await page.locator(".vehicle-row").count()) > 0);

// Changing an existing service waits on the move first (so the move can't
// hand back parts the change also moves); it goes through. Plan a job, then
// schedule it.
await page.goto(base);
await page.waitForSelector(".vehicle-row");
await startService(page, base, "Red Tacoma", "Plan or schedule a service");
await page.fill('[data-list-rows="titles"] [data-item-title]', "Wiper blades");
await page.click('.modal button:text-is("Save")');
await page.waitForFunction(() => (window.__db["vehicles/v2/services"] || []).some((s) => s.title === "Wiper blades"));
await page.goto(`${base}?vehicle=v2`);
const row = `.service-row:has(.row-title-text:text-is("Wiper blades"))`;
await page.click(`${row} [data-act="schedule-service"]`);
await page.fill("#field-scheduleOn", "2030-03-01");
await page.click(".modal #form-submit");
const saved = await page
  .waitForFunction(
    () => (window.__db["vehicles/v2/services"] || []).some((s) => s.title === "Wiper blades" && s.committed === true),
    null,
    { timeout: 20000 }
  )
  .then(() => true, () => false);
check("an edit saves", saved);

// A list the database never answers offers a reload instead of sitting on
// "Loading…" for good -- a home-screen app has no reload button of its own.
await page.addInitScript(() => {
  window.__neverAnswer = true;
});
await page.goto(`${base}?parts`);
const offered = await page
  .waitForSelector("#parts-list [data-reload]", { timeout: 20000 })
  .then(() => true, () => false);
check("a parts list that never loads offers a reload", offered);
check("…and the Garage tab is still there", await page.isVisible("#tabs a[data-tab=garage]"));
report(app.errors);
await app.close();
