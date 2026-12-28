// Buying by the box: a part says how it's packaged, a purchase is entered in
// packages, and the shelf counts what's inside. Plus the Inventory page's
// vehicle chips and its Running low list, grouped by store.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");
const app = await launchApp(FIXTURE, { viewport: { width: 390, height: 844 } });
const { page, base } = app;
const part = (id) => page.evaluate((id) => window.__db.parts.find((p) => p.id === id), id);
const lastBuy = () => page.evaluate(() => window.__db.purchases.filter((p) => p.kind === "bought").pop());
const labelOf = (name) => page.locator(`.field:has([data-field="${name}"]) label`).innerText();
const calc = () => page.locator('.field:has([data-field="quantity"]) .field-hint').innerText();
const openParts = async () => {
  await page.goto(`${base}?parts`, { waitUntil: "networkidle" });
  await page.waitForSelector(".part-row");
  await page.waitForTimeout(300);
};
const list = () => page.locator("#parts-list").innerText();

// 1. Say how it's packaged.
await openParts();
await page.click('.part-row[data-id="p1"] .row-title-text');
await page.waitForSelector(".modal");
check("How many in one is hidden until it comes in a package", !(await page.isVisible("#field-perPackage")));
await page.selectOption("#field-packageName", "box");
check("picking a box asks how many are in it", (await page.isVisible("#field-perPackage")) && /How many qt in one box/i.test(await labelOf("perPackage")));
check("…and prices it by the box", /Cost per box/i.test(await labelOf("unitCost")));
await page.click('.modal button:text-is("Save changes")');
check("a box with no size is refused", /how many qt come in one box/i.test(await page.locator("#form-error").innerText()));
await page.fill("#field-perPackage", "6");
await page.fill("#field-unitCost", "37.00");
await page.fill("#field-vendor", "Sam's Club");
await page.click('.modal button:text-is("Save changes")');
await page.waitForTimeout(300);
let oil = await part("p1");
check("the packaging is saved", oil.packageName === "box" && oil.perPackage === 6);
check("the box price is kept exactly, the quart's share rounded", oil.packageCostCents === 3700 && oil.unitCostCents === 617);
check("the shelf still counts quarts", oil.unit === "qt" && oil.quantity === 8);
const row = await page.locator('.part-row[data-id="p1"]').innerText();
check("the row reads box of 6 qt at $37.00 per box", /box of 6 qt/.test(row) && /\$37\.00 per box/.test(row));

// 2. Buy 1, 2 or 3 boxes.
for (const [boxes, quarts] of [[1, 6], [2, 12], [3, 18]]) {
  const before = (await part("p1")).quantity;
  await page.click('[data-act="log-purchase"][data-id="p1"]');
  await page.waitForSelector(".modal");
  if (boxes === 1) {
    check("the purchase asks for boxes", /How many boxes/i.test(await labelOf("quantity")));
    check("…at a price per box, starting from the last one", /Price per box/i.test(await labelOf("price")) && (await page.inputValue("#field-price")) === "37.00");
    check("…from the store it came from", (await page.inputValue("#field-vendor")) === "Sam's Club");
    await page.fill("#field-quantity", "1.5");
    await page.click('.modal button:text-is("Log it")');
    check("part of a box is refused", /Whole boxes/.test(await page.locator("#form-error").innerText()));
  }
  await page.fill("#field-quantity", String(boxes));
  check(`${boxes} works out as ${quarts} qt`, new RegExp(`= ${quarts} qt`).test(await calc()));
  await page.click('.modal button:text-is("Log it")');
  await page.waitForTimeout(300);
  check(`…and adds ${quarts} to the shelf`, (await part("p1")).quantity === before + quarts);
}
const entry = await lastBuy();
check("the log keeps the boxes, the quarts and the total", entry.packages === 3 && entry.quantity === 18 && entry.change === 18 && entry.totalCents === 11100);
check("the row's history says boxes", /Bought 3 boxes from Sam's Club/.test(await page.locator('.part-row[data-id="p1"]').innerText()));

// 3. A new price and store become the part's own.
await page.click('[data-act="log-purchase"][data-id="p1"]');
await page.waitForSelector(".modal");
await page.fill("#field-quantity", "1");
await page.fill("#field-price", "40");
await page.fill("#field-vendor", "Menards");
await page.click('.modal button:text-is("Log it")');
await page.waitForTimeout(300);
oil = await part("p1");
check("the latest price and store are kept on the part", oil.packageCostCents === 4000 && oil.vendor === "Menards");

// 4. A part bought singly is unchanged: price each, no box line.
await page.click('[data-act="log-purchase"][data-id="p2"]');
await page.waitForSelector(".modal");
check("a part with no packaging asks for a price each", /Price each/i.test(await labelOf("price")));
await page.click('.modal button:text-is("Cancel")');

// 5. Vehicle chips. The filter fits only the Odyssey; oil and coolant fit all.
await page.evaluate(() => {
  const p = (id) => window.__db.parts.find((x) => x.id === id);
  p("p2").fitsVehicleIds = ["v1"];
  Object.assign(p("p1"), { quantity: 5, minQuantity: 12, vendor: "Sam's Club", packageCostCents: 3700 });
  Object.assign(p("p2"), { quantity: 0, minQuantity: 2, vendor: "Amazon", unitCostCents: 900 });
  sessionStorage.setItem("family-garage-test-standard", JSON.stringify(window.__db));
});
await openParts();
check("All shows the oil filter", /Oil filter/.test(await list()));
await page.click('[data-act="filter-vehicle"][data-id="v2"]');
check("Red Tacoma hides what only fits the Odyssey", !/Oil filter/.test(await list()));
check("…and keeps what fits anything", /0W-20 oil/.test(await list()));
await page.click('[data-act="filter-vehicle"][data-id="v1"]');
check("Blue Odyssey shows it", /Oil filter/.test(await list()));
await page.click('[data-act="filter-vehicle"][data-id=""]');

// 6. Running low, by store. Planned jobs hold 5 qt and a filter.
await page.click('[data-act="filter-low"]');
const heads = (await page.locator("#parts-list .section-title").allTextContents()).map((t) => t.replace(/\s+/g, " ").trim());
check("Running low groups by store", heads.some((h) => /Buy at Amazon/.test(h)) && heads.some((h) => /Buy at Sam's Club/.test(h)));
const oilRow = page.locator('.shop-row[data-id="p1"]');
check("oil is bought in whole boxes: 12 qt short is 2", /Buy 2 boxes \(12 qt\)/.test(await oilRow.innerText()));
check("…at the exact box price", /about \$74\.00/.test(await oilRow.innerText()));
await page.click('[data-act="filter-vehicle"][data-id="v2"]');
check("a vehicle chip narrows the shopping list too", (await page.locator('.shop-row[data-id="p2"]').count()) === 0 && (await oilRow.count()) === 1);
await oilRow.locator('[data-act="buy-short"]').click();
await page.waitForSelector(".modal");
check("Bought starts from the boxes on the list", (await page.inputValue("#field-quantity")) === "2");
await page.click('.modal button:text-is("Log it")');
await page.waitForTimeout(400);
check("…puts them on the shelf", (await part("p1")).quantity === 17);

report(app.errors);
await app.close();
