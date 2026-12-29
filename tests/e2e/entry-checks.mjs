// Slips are questioned as they're typed, and saved if they're meant. And the
// same figures read the same on every screen that shows them.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { fileURLToPath } from "node:url";

const { page, base, errors, close } = await launchApp(fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url)));
const day = (ago) => {
  const d = new Date();
  d.setDate(d.getDate() - ago);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const field = (name) => page.locator(`#field-${name}`);
const save = () => page.click('#form-submit');
const closed = () => page.waitForSelector(".modal", { state: "detached", timeout: 5000 }).then(() => true, () => false);
const text = () => page.locator(".modal").innerText();

// v1 filled up at 92,000 (180 days ago), 95,100 (90) and 98,450 (5).
await page.goto(`${base}?vehicle=v1`);
await page.click('[data-act="edit-fillup"][data-id="f3"]');
await field("total").fill("5000");
await save();
check("a lost decimal point is questioned", /a gallon/.test(await text()));
await field("total").fill("50.00");
await save();
check("fixed, it saves", await closed());
check("with the right amount", (await page.evaluate(() => window.__db["vehicles/v1/fillups"].find((f) => f.id === "f3").totalCents)) === 5000);

await page.click('[data-act="edit-service"][data-id="s1"]');
await field("servicedOn").fill(day(100));
await field("odometer").fill("98450");
await save();
check("today's mileage on an old visit is questioned", /92,000.*95,100/.test(await text()));
await save();
check("saved again as it is, it goes through", await closed());

// Correcting a record that repeats doesn't schedule another each time.
await page.evaluate(() => { Object.assign(window.__db["vehicles/v1/services"].find((s) => s.id === "s1"), { repeatMonths: 6, repeatMiles: null, odometerMiles: null }); sessionStorage.setItem("family-garage-test-standard", JSON.stringify(window.__db)); });
await page.goto(`${base}?vehicle=v1`);
const count = () => page.evaluate(() => window.__db["vehicles/v1/services"].length);
const before = await count();
await page.click('[data-act="edit-service"][data-id="s1"]');
check("an old visit with no mileage isn't given today's", (await field("odometer").inputValue()) === "");
await field("shop").fill("Elsewhere");
await save();
await closed();
check("correcting a repeating record doesn't schedule another", (await count()) === before);

// v2: 5,200 miles on 17.1 gallons, the only measured stretch.
await page.goto(`${base}?vehicle=v2`);
await page.waitForSelector(".hero");
check("the vehicle page shows its highest odometer reading", (await page.locator("#vehicle-body").innerText()).includes("45,300"));
await page.goto(base);
await page.waitForSelector(".vehicle-card");
check("and the garage shows the same", (await page.locator('.vehicle-card:has-text("Red Tacoma")').innerText()).includes("45,300"));

await close();
report(errors);
