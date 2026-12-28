// The garage screen is home base: each vehicle card has a fill-up for that
// vehicle. The Service tab lists everything planned or scheduled across the
// garage with Schedule and Mark done, starts new services, and offers Plan on
// a job the schedule says is due. A vehicle's own page is its history, plus
// Log fill-up.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report, startService } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");

const app = await launchApp(FIXTURE);
const { page, base } = app;
const services = (v) => page.evaluate((v) => window.__db[`vehicles/${v}/services`], v);
const oil = () => page.evaluate(() => window.__db.parts.find((p) => p.id === "p1").quantity);
const openRow = (title) => `#open-services .open-service-row:has(.row-title-text:text-is("${title}"))`;

// The vehicle page is history, plus Log fill-up.
await page.goto(`${base}?vehicle=v1`, { waitUntil: "networkidle" });
await page.waitForSelector(".hero-figure");
check("the vehicle page has Log fill-up", (await page.locator('[data-act="log-fuel"]').count()) === 1);
check("…but no longer starts services", (await page.locator('[data-act="log-service"], [data-act="log-visit"]').count()) === 0);

// The Service tab lists what's planned and scheduled.
await page.goto(`${base}?service`, { waitUntil: "networkidle" });
await page.waitForSelector("#open-services-body:not(:has(.loading))");
await page.waitForTimeout(300);
check("the Service tab lists planned services across the garage", (await page.locator(openRow("Brake pads")).count()) === 1 && /Blue Odyssey/.test(await page.locator(openRow("Brake pads")).textContent()));

// A vehicle card's own fill-up, with no vehicle to pick.
await page.goto(base, { waitUntil: "networkidle" });
await page.waitForSelector(".vehicle-card");
const fillupsBefore = (await page.evaluate(() => window.__db["vehicles/v2/fillups"])).length;
await page.click('.vehicle-card:has-text("Red Tacoma") [data-act="garage-fillup"]');
await page.waitForSelector(".modal");
check("…straight to the fill-up sheet, no picker", (await page.locator(".picker-list").count()) === 0);
await page.fill("#field-odometer", "61000");
await page.fill("#field-gallons", "18.2");
await page.fill("#field-total", "62.00");
await page.click('.modal button:text-is("Log fill-up")');
await page.waitForTimeout(500);
check("the card's fill-up logs it on that vehicle", (await page.evaluate(() => window.__db["vehicles/v2/fillups"])).length === fillupsBefore + 1);

// + Service → plan, for a picked vehicle.
await startService(page, base, "Red Tacoma", "Plan or schedule a service");
await page.fill('[data-list-rows="titles"] [data-item-title]', "Cabin air filter");
await page.click("[data-parts-add]");
await page.selectOption("[data-part-id]", "p1");
await page.fill("[data-part-qty]", "1");
await page.dispatchEvent("[data-part-qty]", "change");
await page.click('.modal button:text-is("Save")');
await page.waitForTimeout(600);
const planned = (await services("v2")).find((s) => s.title === "Cabin air filter");
check("+ Service plans it on the vehicle picked", planned?.status === "scheduled" && !planned.committed);
check("…and it shows under Planned straight away", /Planned/.test(await page.locator("#open-services-body").textContent()) && (await page.locator(openRow("Cabin air filter")).count()) === 1);

// Schedule it from the Service tab.
const shelf = await oil();
await page.click(`${openRow("Cabin air filter")} [data-act="schedule-open"]`);
await page.waitForSelector(".modal .check-line");
await page.fill("#field-scheduleOn", "2030-06-01");
await page.click(".modal #form-submit");
await page.waitForTimeout(600);
check("Schedule from the garage takes its parts out", (await oil()) === shelf - 1 && (await services("v2")).find((s) => s.title === "Cabin air filter")?.committed === true);
check("…and it moves under Scheduled", /Scheduled[\s\S]*Cabin air filter/.test(await page.locator("#open-services-body").textContent()));

// Mark it done from the Service tab.
await page.click(`${openRow("Cabin air filter")} [data-act="done-open"]`);
await page.click('.modal .picker-option:has-text("A new record")');
await page.waitForSelector(".modal");
await page.click('.modal button:text-is("Mark done")');
await page.waitForTimeout(600);
check("Mark done from the garage finishes it", (await services("v2")).some((s) => s.title === "Cabin air filter" && s.status === "done"));
check("…and it leaves the list", (await page.locator(openRow("Cabin air filter")).count()) === 0);
check("…without taking its parts twice", (await oil()) === shelf - 1);

// Plan, on a job the schedule says is due (Blue Odyssey's oil change is overdue).
await page.click('#due-list .plan-row:has(.row-title-text:text-is("Oil change")) [data-act="plan-due"]');
await page.waitForTimeout(600);
const oilChange = (await services("v1")).find((s) => s.title === "Oil change" && s.status !== "done");
check("Plan on a due job makes it a planned service", !!oilChange && !oilChange.committed);
check("…and opens it to add its parts, since none are set for the job", (await page.locator(".modal [data-parts-add]").count()) === 1);
await page.click('.modal button:text-is("Cancel")');
await page.waitForTimeout(500);
check("…listed under Planned", (await page.locator(openRow("Oil change")).count()) === 1);

report(app.errors);
await app.close();
