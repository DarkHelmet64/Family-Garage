// The parts shelf counts what's physically there. Booking a job only sets
// its parts aside -- the shelf doesn't move -- and the parts come off when
// the job is done. Editing a finished job moves only the difference, and
// deleting it puts its parts back. This is the core promise the rest of the
// parts feature set is built on.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report, startService } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");

const app = await launchApp(FIXTURE);
const { page, base } = app;
const oilQty = () => page.evaluate(() => window.__db.parts.find((p) => p.id === "p1").quantity);
const job = (title) => page.evaluate((title) => window.__db["vehicles/v1/services"].find((s) => s.title === title), title);
const row = (title) => `.service-row:has(.row-title-text:text-is("${title}"))`;

// The standard garage has 8 qt on the shelf, 5 of it set aside by two booked jobs.
await page.goto(`${base}?vehicle=v1`, { waitUntil: "networkidle" });
await page.waitForSelector(".hero-figure");
await page.waitForTimeout(500);
const baseline = await oilQty();
check("the shelf starts at what's physically there", baseline === 8);

// 1. Booking a job sets parts aside; the shelf doesn't move.
await startService(page, base, "Blue Odyssey", "Plan or schedule a service");
await page.fill('[data-list-rows="titles"] [data-item-title]', "Belt replacement");
await page.fill("#field-dueOn", "2030-01-01");
await page.click("[data-parts-add]");
const optionText = await page.locator('[data-part-id] option[value="p1"]').textContent();
check("the picker shows what's free, not the whole shelf", /^0W-20 oil \(3 qt free\)$/.test(optionText));
await page.selectOption("[data-part-id]", "p1");
await page.fill("[data-part-qty]", "3");
await page.dispatchEvent("[data-part-qty]", "change");
check("asking for exactly what's free raises no warning", !/only 3 qt free/.test(await page.locator(".modal").textContent()));
await page.click('.modal button:text-is("Save")');
await page.waitForTimeout(400);
check("booking a job doesn't move the shelf", (await oilQty()) === baseline);
check("…the job carries what it needs", (await job("Belt replacement"))?.partsNeeded?.[0]?.quantity === 3);
await page.goto(`${base}?vehicle=v1`, { waitUntil: "networkidle" });
await page.waitForSelector(".hero-figure");

// 2. Editing a booked job still doesn't move it.
await page.click(row("Belt replacement"));
await page.waitForSelector(".modal");
await page.fill("[data-part-qty]", "5");
await page.dispatchEvent("[data-part-qty]", "change");
check("asking for more than is free says so", /only 3 qt free/.test(await page.locator(".modal").textContent()));
await page.click('.modal button:text-is("Save changes")');
await page.waitForTimeout(400);
check("editing a booked job doesn't move the shelf", (await oilQty()) === baseline);

// 3. Finishing it takes its parts off.
await page.click(`${row("Belt replacement")} [data-act="complete-service"]`);
await page.click('.modal .picker-option:has-text("A new record")');
await page.waitForSelector(".modal");
await page.click('.modal button:text-is("Mark done")');
await page.waitForTimeout(500);
check("finishing a job takes its parts off the shelf", (await oilQty()) === baseline - 5);
const used = await page.evaluate(() => window.__db.purchases.find((e) => e.kind === "job" && e.done && e.serviceTitle === "Belt replacement"));
check("…and logs what it used", used?.change === -5 && used?.quantity === 5);

// 4. Editing the finished job moves only the difference.
const done = await page.evaluate(() => window.__db["vehicles/v1/services"].find((s) => s.title === "Belt replacement" && s.status === "done"));
await page.click(`[data-act="edit-service"][data-id="${done.id}"]`);
await page.waitForSelector(".modal");
await page.fill("[data-part-qty]", "4");
await page.dispatchEvent("[data-part-qty]", "change");
await page.click('.modal button:text-is("Save")');
await page.waitForTimeout(400);
check("using less on a finished job puts the difference back", (await oilQty()) === baseline - 4);

// 5. Deleting the finished job puts its parts back.
await page.click(`[data-act="edit-service"][data-id="${done.id}"]`);
await page.waitForSelector(".modal");
await page.click('.modal button:text-is("Delete this service record")');
await page.waitForSelector('.modal:has-text("Delete this record?")');
check("deleting a finished job says it leaves the history", /removes it from the history\. Its parts go back on the shelf\./.test(await page.locator('.modal:has-text("Delete this record?")').innerText()));
await page.click('.modal button:text-is("Delete")');
await page.waitForTimeout(400);
check("deleting a finished job puts its parts back", (await oilQty()) === baseline);

// 6. Deleting a booked job changes nothing.
await page.click(row("Brake pads"));
await page.waitForSelector(".modal");
await page.click('.modal button:text-is("Delete this service")');
await page.waitForSelector('.modal:has-text("Delete this plan?")');
const planText = await page.locator('.modal:has-text("Delete this plan?")').innerText();
check("deleting a plan says what stays, and nothing about parts", /Past records and any repeating reminder stay\./.test(planText) && !/go back/.test(planText));
await page.click('.modal button:text-is("Delete")');
await page.waitForTimeout(400);
check("deleting a booked job doesn't move the shelf", (await oilQty()) === baseline);

report(app.errors);
await app.close();
