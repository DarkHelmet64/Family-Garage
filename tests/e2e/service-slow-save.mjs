// Planning, scheduling and finishing from the Service page show there at once,
// not once a slow connection has confirmed every step.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { fileURLToPath } from "node:url";

const { page, base, errors, close } = await launchApp(fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url)));
page.setDefaultTimeout(8000);
await page.goto(`${base}?service`);
await page.waitForSelector("#due-list .plan-row");
await page.waitForTimeout(400);
// Every write takes far longer to confirm than the page is given.
await page.evaluate(() => { window.__confirmAfter = 60000; });
const WITHIN = 1000;
const section = (title) =>
  page.evaluate((title) => {
    const row = [...document.querySelectorAll("#open-services-body .open-service-row")].find((r) => r.querySelector(".row-title-text").textContent === title);
    return row ? row.closest(".list").previousElementSibling.textContent.trim().split(/\s/)[0] : null;
  }, title);
const becomes = async (title, wanted) => {
  const until = Date.now() + WITHIN;
  while (Date.now() < until) {
    if ((await section(title)) === wanted) return true;
    await page.waitForTimeout(40);
  }
  return false;
};

await page.locator("#due-list .plan-row", { hasText: "Tire rotation" }).locator('[data-act="plan-due"]').click();
check("Plan moves the job up to Planned at once", await becomes("Tire rotation", "Planned"));
check("and it's no longer listed as due", !(await page.locator("#due-list .plan-row", { hasText: "Tire rotation" }).count()));

await page.locator(".open-service-row", { hasText: "Brake pads" }).locator('[data-act="schedule-open"]').click();
await page.waitForSelector("#form-submit");
const day = page.locator('.modal input[type="date"]');
if (!(await day.inputValue())) await day.fill("2027-01-20");
await page.click("#form-submit");
check("Schedule moves it to Scheduled at once", await becomes("Brake pads", "Scheduled"));

await page.locator(".open-service-row", { hasText: "Wiper blades" }).locator('[data-act="done-open"]').click();
await page.click('.picker-option[data-value="new"]');
await page.click("#form-submit");
check("Mark done takes it off at once", await becomes("Wiper blades", null));

check("no page errors", errors.length === 0);
await close();
report(errors);
