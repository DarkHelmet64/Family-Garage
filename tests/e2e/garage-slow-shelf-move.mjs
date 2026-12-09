// The one-time move to physical shelf counts gives a part back what an
// old-style booked job had taken, in a transaction -- and transactions need
// the server. When one never answers (a stalled connection, or Safari's
// local database wedged on an iPad), nothing else may wait on it:
//  - the garage draws Coming Up without it,
//  - the parts page draws its shelf, and its back link still works,
//  - parts with nothing to give back are stamped anyway, no transaction,
//  - and a save that waits on the move gives up waiting after a while.
import path from "node:path";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { launchApp, check, report, startService } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");
// b1 booked the old way, holding 2 qt of p1 -- so p1 needs a transaction,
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
check("Coming Up draws while the shelf move is still waiting on the server", await settled("#coming-up-body"));

await page.goto(`${base}?parts`);
check("the parts page draws its shelf while the move waits", await settled("#parts-list"));
await page.waitForTimeout(300);
const stamps = await page.evaluate(() => Object.fromEntries(window.__db.parts.map((p) => [p.id, p.stockModel || 0])));
check("parts with nothing to give back are stamped without a transaction", stamps.p2 === 2 && stamps.p3 === 2);
check("…while the one that needs a transaction is still waiting on it", !stamps.p1);

await page.click("a.back-link");
await page.waitForSelector(".vehicle-row", { timeout: 4000 }).catch(() => {});
check("the back link still takes you to the garage", !new URL(page.url()).search && (await page.locator(".vehicle-row").count()) > 0);

// Changing an existing service waits on the move first (so the move can't
// hand back parts the change also moves); with the move stalled it gives up
// after the limit rather than hanging, and the save goes through. Plan a
// job, then schedule it.
await page.goto(base);
await page.waitForSelector(".vehicle-row");
await startService(page, base, "Red Tacoma", "Plan or schedule a service");
await page.fill('[data-list-rows="titles"] [data-item-title]', "Wiper blades");
await page.click('.modal button:text-is("Save")');
await page.waitForFunction(() => (window.__db["vehicles/v2/services"] || []).some((s) => s.title === "Wiper blades"));
await page.goto(`${base}?vehicle=v2`);
const row = `.service-row:has(.row-title-text:text-is("Wiper blades"))`;
await page.click(`${row} [data-act="schedule-service"]`);
await page.fill("#field-dueOn", "2030-03-01");
await page.click('.modal button:text-is("Save changes")');
const saved = await page
  .waitForFunction(
    () => (window.__db["vehicles/v2/services"] || []).some((s) => s.title === "Wiper blades" && s.committed === true),
    null,
    { timeout: 20000 }
  )
  .then(() => true, () => false);
check("an edit stops waiting on a stalled move and saves", saved);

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
check("…and the back link is still there", (await page.locator("a.back-link").count()) === 1);
report(app.errors);
await app.close();
