// Needs attention on the Garage page: how each kind of item reads, where its
// buttons go, and that "Not now" sticks across a reload and can be undone.
// What qualifies is covered by tests/unit/attention.test.mjs.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");
const app = await launchApp(FIXTURE, { viewport: { width: 390, height: 844 } });
const { page, base } = app;
const db = (path) => page.evaluate((path) => window.__db[path], path);
const garage = async () => {
  await page.goto(base, { waitUntil: "networkidle" });
  await page.waitForSelector("#coming-up-body:not(:has(.loading))");
  await page.waitForTimeout(500);
};
// Blue Odyssey: brake pads a plan it has parts for, wiper blades short of
// oil, oil changes done at a shop, rotations often done and not scheduled.
const setup = () =>
  page.evaluate(() => {
    const iso = (n) => { const d = new Date(); d.setDate(d.getDate() + n); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
    const store = window.__db;
    const services = store["vehicles/v1/services"];
    services.find((s) => s.title === "Oil change").shop = "Smedleys";
    for (const i of [1, 2, 3]) services.push({ id: `rot${i}`, title: "Wheel balance", status: "done", items: [{ title: "Wheel balance" }], servicedOn: iso(i * 90 - 700), odometerMiles: 80000 + i * 4500, shop: "Home" });
    services.push({ id: "past", title: "Air filter", status: "scheduled", committed: true, dueOn: iso(-2), partsNeeded: [] });
    // Red Tacoma's own oil change, done at home, long overdue, nothing on the shelf.
    Object.assign(store["vehicles/v2/services"].find((s) => s.title === "Oil change"), { servicedOn: iso(-300), shop: "Home" });
    Object.assign(store.parts.find((p) => p.id === "p1"), { quantity: 2, vendor: "Menards", packageName: "box", perPackage: 6 });
    Object.assign(store.parts.find((p) => p.id === "p2"), { quantity: 0, minQuantity: 1, vendor: "Amazon", fitsVehicleIds: ["v2"] });
    // Written straight into the store, so have the app work the summaries out again.
    for (const v of store.vehicles) v.statsVersion = 0;
    sessionStorage.setItem("family-garage-test-standard", JSON.stringify(store));
  });
const item = (type, text) => page.locator(`.att-item[data-type="${type}"]`, text ? { hasText: text } : {});
const group = (n) => page.locator(`.att-group[data-group="${n}"]`);

await page.goto(base, { waitUntil: "networkidle" });
await setup();
await garage();

check("a booked job past its day asks to be marked done", /was scheduled for .*Mark it done\?/.test(await item("past").innerText()));
check("…under Now", (await group(0).locator('[data-type="past"]').count()) === 1);
const tacoma = await item("due", "Red Tacoma").innerText();
check("a due job says what's missing from the shelf", /✗ Oil filter · none on the shelf/.test(tacoma));
check("one a shop does says so instead", /Usually done at Smedleys · they supply the parts/.test(await item("due", "Blue Odyssey").innerText()));
check("a plan short of parts says how much, and where to buy it", /needs 1 qt 0W-20 oil \(Menards\).*/.test(await item("short", "Wiper blades").innerText()));
check("shopping is one row per store, in boxes", /2 boxes \(12 qt\) 0W-20 oil/.test(await item("shop", "Menards").innerText()) && (await item("shop", "Amazon").count()) === 1);
check("When you get a chance starts folded", (await item("never").count()) === 0 && (await group(2).count()) === 1);
// The oil change, the job past its day, and two plans due within the month.
check("the cards count what's due", /4 due/.test(await page.locator('[data-due-for="v1"]').innerText()) && (await page.locator('[data-due-for="v1"]').getAttribute("class")).includes("overdue"));

// Not now.
await item("due", "Red Tacoma").locator('[data-act="snooze"]').click();
check("Not now takes it off", (await item("due", "Red Tacoma").count()) === 0);
check("…and off the card's count", /Nothing due/.test(await page.locator('[data-due-for="v2"]').innerText()));
await page.click(".toast-action");
check("Undo puts it back", (await item("due", "Red Tacoma").count()) === 1);
await item("due", "Red Tacoma").locator('[data-act="snooze"]').click();
await item("shop", "Amazon").locator('[data-act="snooze"]').click();
await page.waitForTimeout(300);
await garage();
check("Not now holds after a reload", (await item("due", "Red Tacoma").count()) === 0 && (await item("shop", "Amazon").count()) === 0);
check("…without hiding other stores", (await item("shop", "Menards").count()) === 1);

// Plan at the usual shop, in one tap.
await item("due", "Blue Odyssey").locator('.att-actions [data-act="plan-due"]').click();
await page.waitForTimeout(600);
const planned = (await db("vehicles/v1/services")).find((s) => s.title === "Oil change" && s.status !== "done");
check("Plan books it with that shop supplying the parts", planned?.shop === "Smedleys" && planned?.partsFrom === "shop" && (await page.locator(".modal").count()) === 0);
check("…and the due row gives way to the plan", (await item("due", "Blue Odyssey").count()) === 0);

// Add to schedule.
await page.click('[data-act="toggle-later"]');
check("unfolding shows what's never been logged", /State inspection/.test(await item("never", "Blue Odyssey").innerText()));
await item("unscheduled", "Blue Odyssey").locator('.att-actions [data-act="add-rules"]').click();
await page.waitForSelector(".modal");
check("Add to schedule starts from how often it's been done", (await page.inputValue("#field-miles0")) === "4500" && (await page.inputValue("#field-months0")) === "3");
await page.fill("#field-months0", "4");
await page.click('.modal button:text-is("Add to schedule")');
await page.waitForTimeout(600);
const rule = (await db("vehicles/v1/schedule")).find((e) => e.title === "Wheel balance");
check("…and adds it as adjusted", rule?.everyMiles === 4500 && rule?.everyMonths === 4);
check("…and stops offering it", (await item("unscheduled", "Blue Odyssey").count()) === 0);

// Already done, and a plan with nothing known about its parts.
await page.evaluate(() => { window.__db.vehicles.find((v) => v.id === "v2").snoozed = {}; sessionStorage.setItem("family-garage-test-standard", JSON.stringify(window.__db)); });
await garage();
await item("due", "Red Tacoma").locator('[data-act="already-done"]').click();
await page.click('.modal .picker-option:has-text("A new record")');
await page.waitForSelector(".modal");
check("Already done opens a finished record with the job filled in", (await page.inputValue("[data-item-title]")) === "Oil change");
await page.click('.modal button:text-is("Cancel")');
await page.waitForTimeout(400);
await item("due", "Red Tacoma").locator(".att-row").click();
await page.waitForSelector(".modal");
check("tapping a due job plans it, then asks for its parts", (await page.locator("[data-parts-add]").count()) === 1 && (await db("vehicles/v2/services")).some((s) => s.title === "Oil change" && s.status !== "done"));
await page.click('.modal button:text-is("Cancel")');
await page.waitForTimeout(400);

// Shopping opens the list for that store.
await item("shop", "Menards").locator(".att-row").click();
await page.waitForSelector(".shop-row");
const stores = await page.locator("#parts-list .section-title").allTextContents();
check("a store's row opens its shopping list", stores.length === 1 && /Menards/.test(stores[0]));

await garage();
const wide = await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
check("nothing runs off a phone's screen", wide);

report(app.errors);
await app.close();
