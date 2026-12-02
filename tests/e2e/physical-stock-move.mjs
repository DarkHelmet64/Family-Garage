// A garage counted the old way -- booking a job took its parts off the shelf
// and marked it `reserved`, so a part's count was what was free -- moves to
// counting what's physically there, once: each part gets back what booked
// jobs had taken, and is stamped so it's never given back twice.
import path from "node:path";
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { launchApp, check, report } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");

// The standard garage as the old way left it: b1 (2 qt oil) and b2 (3 qt oil,
// 1 filter) booked and reserved, so 8 qt on the shelf read as 3 and 4
// filters as 3. A third part was already moved, and must be left alone.
const source = readFileSync(FIXTURE, "utf8")
  .replace(`shop: "Dave's Auto",\n      notes: "fronts squealing",`, `shop: "Dave's Auto",\n      notes: "fronts squealing",\n      reserved: true,`)
  .replace(`shop: "Dave's Auto",\n      notes: null,\n      partsNeeded: [`, `shop: "Dave's Auto",\n      notes: null,\n      reserved: true,\n      partsNeeded: [`)
  .replace(`{ id: "p1", name: "0W-20 oil", quantity: 8,`, `{ id: "p1", name: "0W-20 oil", quantity: 3,`)
  .replace(`{ id: "p2", name: "Oil filter", quantity: 4,`, `{ id: "p2", name: "Oil filter", quantity: 3,`)
  .replace(`{ id: "p3", name: "Coolant", quantity: 2,`, `{ id: "p3", name: "Coolant", quantity: 2, stockModel: 2,`);
if ((source.match(/reserved: true/g) || []).length !== 2 || !/quantity: 3, unit: "qt"/.test(source)) throw new Error("fixture rewrite didn't take");
const fixture = path.join(mkdtempSync(path.join(tmpdir(), "garage-")), "old-way.mjs");
writeFileSync(fixture, source);

const app = await launchApp(fixture);
const { page, base } = app;
const parts = () => page.evaluate(() => Object.fromEntries(window.__db.parts.map((p) => [p.id, { q: p.quantity, model: p.stockModel }])));

await page.goto(base, { waitUntil: "networkidle" });
await page.waitForSelector(".vehicle-row");
await page.waitForTimeout(700);
let now = await parts();
check("each part gets back what booked jobs had taken", now.p1.q === 8 && now.p2.q === 4);
check("…and is stamped as moved", now.p1.model === 2 && now.p2.model === 2);
check("a part already moved is left alone", now.p3.q === 2);

// Another visit, another page: nothing is given back twice.
await page.goto(`${base}?parts`, { waitUntil: "networkidle" });
await page.waitForTimeout(500);
await page.goto(`${base}?vehicle=v1`, { waitUntil: "networkidle" });
await page.waitForTimeout(500);
now = await parts();
check("later visits change nothing", now.p1.q === 8 && now.p2.q === 4);

// The shelf now reads the way it physically is.
await page.goto(`${base}?parts`, { waitUntil: "networkidle" });
await page.waitForTimeout(400);
const oilRow = await page.locator('.part-row[data-id="p1"]').textContent();
check("the shelf shows 8 qt, 5 set aside, 3 free", /8 qt/.test(oilRow) && /5 qt set aside for jobs · 3 qt free/.test(oilRow));

// A part added now starts out counted the new way.
await page.click("[data-act=add-part]");
await page.waitForSelector(".modal");
await page.fill("#field-name", "Brake cleaner");
await page.fill("#field-quantity", "2");
await page.click('.modal button:text-is("Add it")');
await page.waitForTimeout(300);
check("a new part is stamped from the start", (await page.evaluate(() => window.__db.parts.find((p) => p.name === "Brake cleaner")))?.stockModel === 2);

report(app.errors);
await app.close();

// Offline, the move can't happen yet (it needs the server). Finishing a job
// booked the old way meanwhile mustn't take its parts off a second time:
// they came off when it was booked.
const offline = await launchApp(fixture);
await offline.page.addInitScript(() => {
  if (sessionStorage.getItem("still-offline") !== "no") window.__offline = true;
});
await offline.page.goto(`${offline.base}?vehicle=v1`, { waitUntil: "networkidle" });
await offline.page.waitForSelector(".hero-figure");
await offline.page.waitForTimeout(400);
await offline.page.click('.service-row:has(.row-title-text:text-is("Brake pads")) [data-act="complete-service"]');
await offline.page.waitForSelector(".modal");
await offline.page.click('.modal button:text-is("Mark done")');
await offline.page.waitForTimeout(500);
const oilOffline = await offline.page.evaluate(() => window.__db.parts.find((p) => p.id === "p1"));
check("offline, finishing an old-way job doesn't take its parts twice", oilOffline.quantity === 3 && !oilOffline.stockModel);

// Back online: only the job still booked gives back what it took.
await offline.page.evaluate(() => sessionStorage.setItem("still-offline", "no"));
await offline.page.goto(offline.base, { waitUntil: "networkidle" });
await offline.page.waitForTimeout(700);
const oilOnline = await offline.page.evaluate(() => window.__db.parts.find((p) => p.id === "p1"));
check("back online, the shelf ends up at what's physically there", oilOnline.quantity === 6 && oilOnline.stockModel === 2);
report(offline.errors);
await offline.close();
