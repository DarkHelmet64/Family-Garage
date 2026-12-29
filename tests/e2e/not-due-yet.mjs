// The schedule page holds the rules; planning happens on the Service page,
// which lists every job from them, however far off.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { fileURLToPath } from "node:url";

const { page, base, errors, close } = await launchApp(fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url)));
page.setDefaultTimeout(5000);
const shot = async (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });
const later = "#not-due .plan-row";
const badge = (title) => page.locator(`.schedule-list .row:has(.row-title-text:text-is("${title}")) .badge`).innerText();

// A new rule, months from needing doing.
await page.goto(`${base}?service`);
await page.waitForSelector("#not-due");
check("what's not due yet is folded to a count", /Not due yet · \d+ jobs?/i.test(await page.innerText("#not-due")) && (await page.locator(later).count()) === 0);
const count = async () => Number((await page.innerText("#not-due")).match(/\d+/)[0]);
const before = await count();
await page.click('[data-act="service-vehicle"][data-id="v2"]');
await page.click('[data-act="service-schedule"]');
await page.waitForSelector(".schedule-list");
check("the schedule opens for the vehicle picked", /vehicle=v2&schedule/.test(page.url()) && /Red Tacoma/.test(await page.innerText("#app")));
await page.click('[data-act="add-plan"]');
await page.fill('[data-field="title"]', "Cabin air filter");
await page.fill('[data-field="everyMiles"]', "60000");
await page.click("#form-submit");
await page.waitForSelector('.schedule-list .row-title-text:text-is("Cabin air filter")');
check("it says Not due yet", /^not due yet$/i.test(await badge("Cabin air filter")));
check("nothing there plans a job", !(await page.locator(".schedule-list button").count()));
await shot("schedule");
await page.click(".back-link");
await page.waitForSelector("#not-due");
check("Back returns to Service", page.url().endsWith("?service"));
check("where it's one more not due yet", (await count()) === before + 1);

await page.click('[data-act="toggle-not-due"]');
const mine = page.locator(later, { hasText: "Cabin air filter" });
check("unfolded, it's there, with when it's due", /never logged · due at 60,000 mi/.test(await mine.innerText()));
await shot("service-open");
await page.click('[data-act="service-vehicle"][data-id="v1"]');
check("the vehicle filter covers these too", (await mine.count()) === 0 && !(await page.locator(later, { hasText: "Red Tacoma" }).count()));
await page.click('[data-act="service-vehicle"][data-id="v2"]');

// Planning it early.
await mine.locator('[data-act="plan-due"]').click();
await page.waitForSelector("#form-submit");
await page.click("#form-cancel");
await page.waitForSelector('#open-services-body .row-title-text:text-is("Cabin air filter")');
check("Plan moves it up to Planned", (await mine.count()) === 0);
await page.click('[data-act="service-schedule"]');
await page.waitForSelector(".schedule-list");
check("and the schedule says so", /^planned$/i.test(await badge("Cabin air filter")));

// With no vehicle picked it asks; from the vehicle, Back goes to the vehicle.
await page.goto(`${base}?service`);
await page.waitForSelector("#not-due");
await page.click('[data-act="service-schedule"]');
await page.click('.picker-option:has-text("Blue Odyssey")');
await page.waitForSelector(".schedule-list");
check("with none picked, it asks which vehicle", /vehicle=v1/.test(page.url()));
check("a job due says Overdue", /^overdue$/i.test(await badge("Oil change")));
await page.goto(`${base}?vehicle=v1&schedule`);
check("from the vehicle, Back still goes there", (await page.getAttribute(".back-link", "href")) === "?vehicle=v1");

check("no page errors", errors.length === 0);
await close();
report(errors);
