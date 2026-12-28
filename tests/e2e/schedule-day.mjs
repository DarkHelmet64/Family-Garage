// Schedule a day: tick one or more of a vehicle's plans, pick the day, and
// they're booked together -- parts off the shelf, and a short part bought
// without leaving the sheet. Mark done on a job booked the same day as others
// finishes them as one visit; on its own, it's that job's own sheet.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");
const app = await launchApp(FIXTURE, { viewport: { width: 390, height: 844 } });
const { page, base } = app;

const services = (v = "v1") => page.evaluate((v) => window.__db[`vehicles/${v}/services`], v);
const oil = () => page.evaluate(() => window.__db.parts.find((p) => p.id === "p1").quantity);
const filters = () => page.evaluate(() => window.__db.parts.find((p) => p.id === "p2").quantity);
const setShelf = (id, quantity) =>
  page.evaluate(
    ([id, quantity]) => {
      window.__db.parts.find((p) => p.id === id).quantity = quantity;
      sessionStorage.setItem("family-garage-test-standard", JSON.stringify(window.__db));
    },
    [id, quantity]
  );
const openService = async () => {
  await page.goto(`${base}?service`, { waitUntil: "networkidle" });
  await page.waitForSelector("#open-services-body:not(:has(.loading))");
  await page.waitForTimeout(200);
};
const tick = (title) => page.check(`.check-line:has(.row-title-text:text-is("${title}")) input`);
const error = () => page.locator(".modal #form-error").innerText();
const needRow = (name) => page.locator(`#schedule-needs .need-row:has(.row-title-text:text-is("${name}"))`);
const DAY = "2030-03-15";

// Both plans need 5 qt of oil between them; leave 4 on the shelf.
await page.goto(base, { waitUntil: "networkidle" });
await setShelf("p1", 4);
await openService();

// 1. Schedule a day, from the Planned heading.
await page.click('[data-act="schedule-day"]');
await page.waitForSelector(".modal .check-line");
check("only one vehicle has plans, so no picker", (await page.locator(".picker-list").count()) === 0);
check("the sheet lists both of Blue Odyssey's plans", (await page.locator(".check-line").count()) === 2);
check("…with nothing ticked to start", (await page.locator(".check-line input:checked").count()) === 0);
await tick("Brake pads");
await tick("Wiper blades");
check("ticking both adds their parts up", /Need 5 qt/.test(await needRow("0W-20 oil").innerText()));
check("…and says what's short", /4 on the shelf · short 1/.test(await needRow("0W-20 oil").innerText()));
check("…and what's covered", (await needRow("Oil filter").locator(".ok-mark").count()) === 1);
check("the button counts the jobs", (await page.locator(".modal #form-submit").innerText()) === "Schedule 2 jobs");

await page.click(".modal #form-submit");
check("no day: it asks for one", /Pick the day/.test(await error()));
await page.fill("#field-scheduleOn", DAY);
await page.click(".modal #form-submit");
check("short on the shelf: it won't book it", /Not enough on the shelf: 0W-20 oil/.test(await error()));
check("…and nothing was booked", (await services()).every((s) => !s.committed));

// 2. Bought, from inside the sheet.
await needRow("0W-20 oil").locator("[data-buy]").click();
await page.waitForSelector('.modal h2:text-is("Log a purchase")');
check("Bought opens the purchase sheet with the shortfall filled in", (await page.inputValue("#field-quantity")) === "1");
await page.click('.modal button:text-is("Log it")');
await page.waitForSelector(".modal .check-line");
check("…and comes back with both plans still ticked", (await page.locator(".check-line input:checked").count()) === 2);
check("…and the day kept", (await page.inputValue("#field-scheduleOn")) === DAY);
check("…and the oil now covered", (await needRow("0W-20 oil").locator(".ok-mark").count()) === 1);
check("the purchase is on the shelf", (await oil()) === 5);

// 3. Book them.
await page.click(".modal #form-submit");
await page.waitForTimeout(700);
const booked = (await services()).filter((s) => s.status !== "done");
check("both are scheduled for the day", booked.length === 2 && booked.every((s) => s.committed && s.dueOn === DAY));
check("their parts came off the shelf", (await oil()) === 0 && (await filters()) === 3);
const listText = await page.locator("#open-services-body").textContent();
check("both move under Scheduled", /Scheduled[\s\S]*Brake pads/.test(listText) && /Scheduled[\s\S]*Wiper blades/.test(listText));
check("…and nothing is left to schedule", (await page.locator('[data-act="schedule-open"]').count()) === 0);

// 4. Mark done on one: the other booked that day comes along, as one visit.
await page.click('#open-services .open-service-row:has(.row-title-text:text-is("Brake pads")) [data-act="done-open"]');
await page.click('.modal .picker-option:has-text("A new record")');
await page.waitForSelector(".modal");
check("Mark done brings the same-day job along", (await page.locator(".modal h2").innerText()) === "Log these as one visit");
const lines = await page.locator(".modal [data-item-title]").evaluateAll((els) => els.map((el) => el.value));
check("…with both jobs as lines", lines.includes("Brake pads") && lines.includes("Wiper blades"));
await page.click('.modal button:text-is("Log the visit")');
await page.waitForTimeout(800);
const after = await services();
check("both come off the list", after.filter((s) => s.status !== "done").length === 0);
check("…as one finished visit with both jobs", after.some((s) => s.status === "done" && (s.items || []).length === 2));
check("…without taking the parts a second time", (await oil()) === 0 && (await filters()) === 3);

// 5. Fresh garage: a row's own Schedule ticks just that job; Mark done on a
// job alone on its day is that job's own sheet.
await page.evaluate(() => sessionStorage.clear());
await openService();
await page.click('#open-services .open-service-row:has(.row-title-text:text-is("Wiper blades")) [data-act="schedule-open"]');
await page.waitForSelector(".modal .check-line");
const ticked = await page.locator(".check-line:has(input:checked) .row-title-text").allTextContents();
check("a row's Schedule ticks just that job", ticked.length === 1 && ticked[0] === "Wiper blades");
await page.fill("#field-scheduleOn", DAY);
await page.click(".modal #form-submit");
await page.waitForTimeout(700);
const one = await services();
check("only that job is booked", one.find((s) => s.title === "Wiper blades").committed && !one.find((s) => s.title === "Brake pads").committed);
await page.click('#open-services .open-service-row:has(.row-title-text:text-is("Wiper blades")) [data-act="done-open"]');
await page.click('.modal .picker-option:has-text("A new record")');
await page.waitForSelector(".modal");
check("alone on its day, Mark done is the job's own sheet", (await page.locator(".modal h2").innerText()) === "Mark service done");
await page.click('.modal button:text-is("Cancel")');

// 6. The vehicle page's Schedule opens the same sheet.
await page.goto(`${base}?vehicle=v1`, { waitUntil: "networkidle" });
await page.waitForSelector('[data-act="schedule-service"]');
await page.click('[data-act="schedule-service"]');
await page.waitForSelector(".modal .check-line");
check("the vehicle page's Schedule opens Schedule a day", (await page.locator(".modal h2").innerText()) === "Schedule a day");
check("…with that job ticked", (await page.locator(".check-line:has(input:checked) .row-title-text").allTextContents()).join() === "Brake pads");
await page.fill("#field-scheduleOn", DAY);
await page.click(".modal #form-submit");
await page.waitForTimeout(700);
check("…and books it", (await services()).find((s) => s.title === "Brake pads").committed);

report(app.errors);
await app.close();
