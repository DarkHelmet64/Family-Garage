// Already done and Mark done can add the job to a visit already logged: it
// keeps what it had, the job comes off the list, and parts move only once.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");
const app = await launchApp(FIXTURE, { viewport: { width: 390, height: 844 } });
const { page, base } = app;
const services = (v = "v1") => page.evaluate((v) => window.__db[`vehicles/${v}/services`], v);
const visit = async (id = "s1") => (await services()).find((s) => s.id === id);
const shelf = (id) => page.evaluate((id) => window.__db.parts.find((p) => p.id === id).quantity, id);
const jobLog = () => page.evaluate(() => window.__db.purchases.filter((e) => e.kind === "job"));
const open = async (query = "") => {
  await page.goto(base + query, { waitUntil: "networkidle" });
  await page.waitForTimeout(500);
};
const heading = () => page.locator(".modal h2").innerText();
const lines = () => page.locator(".modal [data-item-title]").evaluateAll((els) => els.map((el) => el.value));
const markDone = (title) => page.click(`#open-services .open-service-row:has(.row-title-text:text-is("${title}")) [data-act="done-open"]`);
const pick = async (text) => {
  await page.click(`.modal .picker-option:has-text("${text}")`);
  await page.waitForSelector(".modal .form-grid");
};
const save = async () => {
  await page.click('.modal button:text-is("Add to visit")');
  await page.waitForTimeout(700);
};

// A visit that used 2 qt of oil, six older ones, a booked job with its parts
// out that repeats, and a job the shop supplies the parts for.
await open();
await page.evaluate(() => {
  const list = window.__db["vehicles/v1/services"];
  Object.assign(list.find((s) => s.id === "s1"), {
    shop: "Home",
    laborCostCents: 1000,
    costCents: 7500,
    parts: [{ partId: "p1", name: "0W-20 oil", unit: "qt", quantity: 2, forJob: "Oil change" }],
  });
  for (let i = 1; i <= 6; i++) list.push({ id: `old${i}`, title: `Old job ${i}`, status: "done", servicedOn: `201${i}-05-01`, odometerMiles: null, items: [{ title: `Old job ${i}` }] });
  Object.assign(list.find((s) => s.id === "b2"), { committed: true, dueOn: "2030-03-15", repeatMonths: 12 });
  list.push({ id: "shop", title: "Alignment", status: "scheduled", partsFrom: "shop", partsNeeded: [{ partId: "p2", name: "Oil filter", unit: "each", quantity: 1 }] });
  window.__db["vehicles/v1/services/b2/photos"] = [{ id: "ph", dataUrl: "data:image/gif;base64,R0lGODlhAQABAAAAACw=", width: 1, height: 1, bytes: 10, addedOn: "2026-01-01" }];
  sessionStorage.setItem("family-garage-test-standard", JSON.stringify(window.__db));
});

// 1. Mark done on a booked job.
await open("?service");
const oil = await shelf("p1");
const filters = await shelf("p2");
const logged = (await jobLog()).length;
await markDone("Wiper blades");
await page.waitForSelector(".modal .picker-option");
check("Mark done asks where the job goes", /Where does "Wiper blades" go\?/.test(await heading()));
check("the newest visit is listed first, with what was done", /93,000 mi · Home[\s\S]*Oil change/.test(await page.locator(".modal .picker-option").nth(1).innerText()));
check("older ones wait behind a button", (await page.locator(".modal .picker-option:visible").count()) === 6);
await page.click("#picker-more");
check("…which shows the rest", (await page.locator(".modal .picker-option:visible").count()) === 8);
await pick("93,000 mi");
check("the visit opens with the job added", (await heading()) === "Add to this visit" && (await lines()).join() === "Oil change,Wiper blades");
check("…its own mileage and shop", (await page.inputValue("#field-odometer")) === "93000" && (await page.inputValue("#field-shop")) === "Home");
check("…and no way to delete the visit from here", (await page.locator(".modal #form-destructive").count()) === 0);
await page.click('.modal button:text-is("Cancel")');
await page.waitForTimeout(200);
check("cancelling changes nothing", (await visit()).items.length === 1 && !!(await visit("b2")));

await markDone("Wiper blades");
await pick("93,000 mi");
const before = await visit();
await save();
const after = await visit();
check("the job is on the visit, which keeps its date and labor", after.items.length === 2 && after.servicedOn === before.servicedOn && after.laborCostCents === 1000);
check("…and its first job still names it", after.title === "Oil change");
check("…with both jobs' parts", after.parts.length === 3 && after.parts.filter((p) => p.forJob === "Wiper blades").length === 2);
check("the booked job is off the list", !(await visit("b2")));
check("parts already out don't come off twice", (await shelf("p1")) === oil && (await shelf("p2")) === filters);
const entries = (await jobLog()).slice(logged);
check("the log has only what the new job used", entries.length === 2 && entries.find((e) => e.partId === "p1")?.quantity === 3 && entries.every((e) => e.serviceTitle === "Wiper blades"));
check("its photo moved over", (await page.evaluate(() => window.__db["vehicles/v1/services/s1/photos"]?.length)) === 1);
const next = (await services()).find((s) => s.title === "Wiper blades" && s.status !== "done");
check("a repeating job is planned again from the visit's date", next?.repeatMonths === 12 && next.dueOn?.slice(5) === after.servicedOn.slice(5) && Number(next.dueOn.slice(0, 4)) === Number(after.servicedOn.slice(0, 4)) + 1);

// 2. A planned job, onto a visit with no mileage: its parts come off now.
await open("?service");
await markDone("Brake pads");
await page.click("#picker-more");
await pick("Old job 1");
check("a visit without mileage isn't given today's", (await page.inputValue("#field-odometer")) === "");
await save();
check("a planned job's parts come off the shelf once", (await shelf("p1")) === oil - 2 && !(await visit("b1")));

// 3. Shop-supplied parts can't go on a visit that used the shelf's.
await open("?service");
await markDone("Alignment");
await page.click('.modal .picker-option:has-text("93,000 mi")');
await page.waitForSelector('.modal:has-text("one record can\'t hold both")');
await page.click(".modal button");
await page.waitForSelector(".modal .picker-option");
check("mixing shop and shelf parts is refused, back at the choice", true);
await pick("Old job 6");
check("…and a visit with no parts takes the shop's", (await page.inputValue("#field-partsFrom")) === "shop");
await save();
check("…without touching the shelf", (await shelf("p2")) === filters && (await visit("old6")).partsFrom === "shop");

// 4. Already done, straight off the schedule, onto a visit listing the job.
await page.evaluate(() => sessionStorage.clear());
await open();
await page.locator('.att-item[data-type="due"]', { hasText: "Blue Odyssey" }).locator('[data-act="already-done"]').click();
await pick("93,000 mi");
check("a job the visit already lists isn't added twice", (await lines()).join() === "Oil change");
await page.click('.modal button:text-is("Cancel")');
await page.evaluate(() => {
  window.__db["vehicles/v1/schedule"][0].title = "Belt check";
  window.__db["vehicles/v1/services"].push({ id: "belt", title: "Belt check", status: "done", servicedOn: "2020-01-01", odometerMiles: 60000, items: [{ title: "Belt check" }] });
  sessionStorage.setItem("family-garage-test-standard", JSON.stringify(window.__db));
  for (const v of window.__db.vehicles) v.statsVersion = 0;
  sessionStorage.setItem("family-garage-test-standard", JSON.stringify(window.__db));
});
await open();
const due = page.locator('.att-item[data-type="due"]', { hasText: "Belt check" });
await due.locator('[data-act="already-done"]').click();
await pick("93,000 mi");
await save();
check("Already done adds the job to the visit", (await visit()).items.map((i) => i.title).join() === "Oil change,Belt check");
check("…and makes no second record", (await services()).filter((s) => s.status === "done").length === 2);

report(app.errors);
await app.close();
