// A service moves through three stages, and the inventory follows:
//   planned   - parts stay on the shelf; the inventory shows them as planned
//   scheduled - needs a date and every part on the shelf; takes them out
//   done      - records them used (a scheduled job's parts are already out)
// A service whose parts the shop supplies never touches the inventory.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report, startService } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");

const app = await launchApp(FIXTURE);
const { page, base } = app;
const oil = () => page.evaluate(() => window.__db.parts.find((p) => p.id === "p1").quantity);
const job = (title) => page.evaluate((title) => window.__db["vehicles/v2/services"].find((s) => s.title === title && s.status !== "done"), title);
const row = (title) => `.service-row:has(.row-title-text:text-is("${title}")):has([data-act="complete-service"])`;
const modalText = () => page.locator(".modal").last().textContent();
const formError = () => page.locator("#form-error").textContent();

await page.goto(`${base}?vehicle=v2`, { waitUntil: "networkidle" });
await page.waitForSelector(".hero-figure");
await page.waitForTimeout(500);
const shelf = await oil(); // 8 on the shelf; Blue Odyssey's two planned jobs mean to use 5

// 1. Plan a service: nothing leaves the shelf.
await startService(page, base, "Red Tacoma", "Plan or schedule a service");
check("a new service starts as planned", (await page.inputValue("#field-stage")) === "planned");
await page.fill('[data-list-rows="titles"] [data-item-title]', "Oil change");
await page.click("[data-parts-add]");
await page.selectOption("[data-part-id]", "p1");
await page.fill("[data-part-qty]", "3");
await page.dispatchEvent("[data-part-qty]", "change");
await page.click('.modal button:text-is("Save")');
await page.waitForTimeout(400);
check("planning a service leaves its parts on the shelf", (await oil()) === shelf);
check("…and it's saved as planned", (await job("Oil change"))?.committed === false);
await page.goto(`${base}?vehicle=v2`, { waitUntil: "networkidle" });
await page.waitForSelector(".hero-figure");
check("the service list says it's planned", /Planned/.test(await page.locator(row("Oil change")).textContent()));

// 2. Scheduling it needs a date, and every part on the shelf -- here from its
// own edit sheet's Stage, which is still there for changing a job's details.
await page.click(`${row("Oil change")} [data-act="schedule-service"]`);
await page.waitForSelector(".modal");
check("Schedule opens Schedule a day", (await page.locator(".modal h2").innerText()) === "Schedule a day");
await page.click('.modal button:text-is("Cancel")');
await page.click(row("Oil change"));
await page.waitForSelector(".modal");
await page.selectOption("#field-stage", "scheduled");
await page.click('.modal button:text-is("Save changes")');
check("scheduling without a date is refused", /needs a date/.test(await formError()));
await page.fill("#field-dueOn", "2030-03-01");
await page.fill("[data-part-qty]", "9");
await page.dispatchEvent("[data-part-qty]", "change");
await page.click('.modal button:text-is("Save changes")');
check("scheduling more than the shelf holds is refused, naming what's short", /Not enough on the shelf/.test(await formError()) && /0W-20 oil \(need 9 qt, have 8\)/.test(await formError()));
await page.fill("[data-part-qty]", "3");
await page.dispatchEvent("[data-part-qty]", "change");
await page.click('.modal button:text-is("Save changes")');
await page.waitForTimeout(400);
check("scheduling takes its parts out of the inventory", (await oil()) === shelf - 3);
check("…and it's saved as scheduled", (await job("Oil change"))?.committed === true);
check("the service list says it's scheduled", /Scheduled · parts out of the inventory/.test(await page.locator(row("Oil change")).textContent()));

// The inventory shows what's out.
await page.goto(`${base}?parts`, { waitUntil: "networkidle" });
await page.waitForTimeout(400);
const oilRow = await page.locator('.part-row[data-id="p1"]').textContent();
check("the shelf shows what's out for scheduled jobs", /3 qt out for scheduled jobs/.test(oilRow) && /5 planned/.test(oilRow));

// 3. Back to planned puts them back.
await page.goto(`${base}?vehicle=v2`, { waitUntil: "networkidle" });
await page.waitForTimeout(300);
await page.click(row("Oil change"));
await page.waitForSelector(".modal");
await page.selectOption("#field-stage", "planned");
await page.click('.modal button:text-is("Save changes")');
await page.waitForTimeout(400);
check("moving it back to planned puts its parts back", (await oil()) === shelf);

// 4. Scheduled, then done: the parts were already out, so nothing moves.
await page.click(`${row("Oil change")} [data-act="schedule-service"]`);
await page.waitForSelector(".modal .check-line");
await page.fill("#field-scheduleOn", "2030-03-01");
await page.click(".modal #form-submit");
await page.waitForTimeout(400);
check("scheduled again: out again", (await oil()) === shelf - 3);
await page.click(`${row("Oil change")} [data-act="complete-service"]`);
await page.click('.modal .picker-option:has-text("A new record")');
await page.waitForSelector(".modal");
await page.click('.modal button:text-is("Mark done")');
await page.waitForTimeout(500);
check("finishing a scheduled job doesn't take its parts twice", (await oil()) === shelf - 3);
const used = await page.evaluate(() => window.__db.purchases.find((e) => e.kind === "job" && e.done && e.serviceTitle === "Oil change"));
check("…and logs them used", used?.change === 0 && used?.quantity === 3);

// 5. The shop supplies the parts: schedule anything, and the shelf never moves.
const before = await oil();
await startService(page, base, "Red Tacoma", "Plan or schedule a service");
await page.fill('[data-list-rows="titles"] [data-item-title]', "Transmission service");
await page.selectOption("#field-stage", "scheduled");
await page.selectOption("#field-partsFrom", "shop");
await page.fill("#field-dueOn", "2030-04-01");
await page.click("[data-parts-add]");
await page.selectOption("[data-part-id]", "p1");
await page.fill("[data-part-qty]", "40");
await page.dispatchEvent("[data-part-qty]", "change");
await page.click('.modal button:text-is("Save")');
await page.waitForTimeout(400);
check("a shop job can be scheduled with parts the shelf doesn't have", (await job("Transmission service"))?.committed === true);
check("…and never touches the inventory", (await oil()) === before);

// 6. Deleting a scheduled job puts its parts back.
await startService(page, base, "Red Tacoma", "Plan or schedule a service");
await page.fill('[data-list-rows="titles"] [data-item-title]', "Top off");
await page.selectOption("#field-stage", "scheduled");
await page.fill("#field-dueOn", "2030-05-01");
await page.click("[data-parts-add]");
await page.selectOption("[data-part-id]", "p1");
await page.fill("[data-part-qty]", "1");
await page.dispatchEvent("[data-part-qty]", "change");
await page.click('.modal button:text-is("Save")');
await page.waitForTimeout(400);
check("scheduling straight away takes the parts out", (await oil()) === before - 1);
await page.goto(`${base}?vehicle=v2`, { waitUntil: "networkidle" });
await page.waitForSelector(".hero-figure");
await page.click(row("Top off"));
await page.waitForSelector(".modal");
await page.click('.modal button:text-is("Delete this service")');
await page.waitForSelector('.modal:has-text("Delete this booking?")');
check("deleting a booking says its parts go back and the rest stays", /Its parts go back on the shelf\. Past records and any repeating reminder stay\./.test(await page.locator('.modal:has-text("Delete this booking?")').innerText()));
await page.click('.modal button:text-is("Delete")');
await page.waitForTimeout(400);
check("deleting a scheduled job puts its parts back", (await oil()) === before);

report(app.errors);
await app.close();
