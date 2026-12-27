// The redesign's frame: one tab bar on every page (a sidebar on a wide
// screen), the Garage's vehicle cards with a fill-up each, the Service tab's
// vehicle chips and due list, and History across the garage.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");

const app = await launchApp(FIXTURE, { viewport: { width: 390, height: 844 } });
const { page, base } = app;
const current = () => page.getAttribute('#tabs a[aria-current="page"]', "data-tab");

// The same four tabs on every page, the right one lit.
for (const [query, tab] of [
  ["", "garage"],
  ["?service", "service"],
  ["?parts", "inventory"],
  ["?purchases", "inventory"],
  ["?history", "history"],
  ["?vehicle=v1", "garage"],
  ["?vehicle=v1&schedule", "service"],
  ["?names", "service"],
]) {
  await page.goto(base + query, { waitUntil: "networkidle" });
  await page.waitForSelector("#tabs");
  check(`${query || "the garage"} has the four tabs, ${tab} lit`, (await page.locator("#tabs a").count()) === 4 && (await current()) === tab);
}

// Tabs go where they say.
await page.goto(base, { waitUntil: "networkidle" });
await page.click('#tabs a[data-tab="service"]');
await page.waitForSelector("#open-services-body");
check("tapping Service opens the Service page", new URL(page.url()).search === "?service");
await page.click('#tabs a[data-tab="history"]');
await page.waitForSelector("#history-body");
check("tapping History opens History", new URL(page.url()).search === "?history");

// The bar stays put while a page redraws itself underneath it.
await page.goto(`${base}?service`, { waitUntil: "networkidle" });
await page.waitForSelector("#open-services-body:not(:has(.loading))");
await page.click('[data-act="service-vehicle"][data-id="v2"]');
check("the tab bar survives a redraw", (await page.locator("#tabs").count()) === 1);

// Garage: one fill-up button per vehicle, with its last fill-up date.
await page.goto(base, { waitUntil: "networkidle" });
await page.waitForSelector(".vehicle-card");
check("each vehicle card has its own fill-up", (await page.locator(".vehicle-card [data-act=garage-fillup]").count()) === 2);
check("the garage no longer has + Service / + Fill-up up top", (await page.locator(".garage-actions").count()) === 0);
check("…nor the planned list (that's the Service tab now)", (await page.locator("#open-services").count()) === 0);
await page.waitForTimeout(800);
check("the fuel button shows the last fill-up date", /Fill-up\s*\w{3} \d+/.test(await page.locator(".vehicle-card:has-text('Blue Odyssey') .vehicle-fuel").innerText()));
check("tapping the card body still opens the vehicle", await (async () => {
  await page.click(".vehicle-card:has-text('Red Tacoma') .vehicle-name");
  await page.waitForSelector(".hero-figure");
  return new URL(page.url()).search === "?vehicle=v2";
})());

// Service: vehicle chips narrow both lists.
await page.goto(`${base}?service`, { waitUntil: "networkidle" });
await page.waitForSelector("#open-services-body:not(:has(.loading))");
await page.waitForTimeout(200);
const plannedFor = () => page.locator("#open-services-body").innerText();
check("All shows Blue Odyssey's planned jobs", /Blue Odyssey/.test(await plannedFor()));
check("…and its due jobs", (await page.locator("#due-list .plan-row").count()) > 0);
await page.click('[data-act="service-vehicle"][data-id="v2"]');
await page.waitForTimeout(150);
check("Red Tacoma's chip hides Blue Odyssey's planned jobs", !/Blue Odyssey/.test(await page.locator("#open-services-body").innerText()));
check("…and its due jobs", !/Blue Odyssey/.test(await page.locator("#due-body").innerText()));
check("…and the chip reads as picked", (await page.getAttribute('[data-act="service-vehicle"][data-id="v2"]', "aria-pressed")) === "true");
await page.click('[data-act="service-vehicle"][data-id="v2"]');
await page.waitForTimeout(150);
check("tapping it again shows everything", /Blue Odyssey/.test(await page.locator("#open-services-body").innerText()));

// History: services, fill-ups and the parts log together, newest first.
await page.goto(`${base}?history`, { waitUntil: "networkidle" });
await page.waitForSelector("#history-body .history-row");
const titles = await page.locator(".history-row .row-title-text").allTextContents();
check("History has fill-ups", titles.some((t) => /Fill-up/.test(t)));
check("…finished services", titles.some((t) => /Oil change/.test(t)));
check("…and the parts log", (await page.locator(".history-row:not(.tappable)").count()) > 0);
check("…under month headings", (await page.locator("#history-body .section-title").count()) > 0);
const days = await page.evaluate(() => {
  const all = [
    ...window.__db["vehicles/v1/fillups"].map((f) => f.filledOn),
    ...window.__db["vehicles/v2/fillups"].map((f) => f.filledOn),
  ].sort();
  return all[all.length - 1];
});
check("…newest first", (await page.locator(".history-row .row-meta").first().innerText()).includes(new Date(`${days}T12:00`).toLocaleDateString(undefined, { month: "short", day: "numeric" })));

await page.click('[data-act="history-kind"][data-id="fuel"]');
check("Fuel shows only fill-ups", (await page.locator(".history-row .row-title-text").allTextContents()).every((t) => /Fill-up/.test(t)));
await page.click('[data-act="history-kind"][data-id="all"]');
await page.click('[data-act="history-vehicle"][data-id="v2"]');
check("a vehicle chip shows only that vehicle", (await page.locator(".history-row.tappable .row-meta").allTextContents()).every((t) => /Red Tacoma/.test(t)));
await page.click('[data-act="history-vehicle"][data-id=""]');

// Tapping a fill-up opens it to edit, and the change shows on return.
await page.click('[data-act="history-kind"][data-id="fuel"]');
await page.click(".history-row.tappable >> nth=0");
await page.waitForSelector(".modal");
check("a fill-up opens its edit sheet", /Edit fill-up/.test(await page.locator(".modal h2").innerText()));
await page.fill("#field-total", "77.77");
await page.click('.modal button:text-is("Save changes")');
await page.waitForTimeout(600);
check("…and the edit shows in History", /\$77\.77/.test(await page.locator("#history-body").innerText()));

// Tapping a finished service opens its record.
await page.click('[data-act="history-kind"][data-id="service"]');
await page.click(".history-row.tappable >> nth=0");
await page.waitForSelector(".modal");
check("a finished service opens its record", (await page.locator(".modal").count()) === 1);
await page.keyboard.press("Escape");

// Wide screen: the bar becomes a sidebar, and nothing overlaps it.
await page.setViewportSize({ width: 1180, height: 820 });
await page.goto(base, { waitUntil: "networkidle" });
await page.waitForSelector(".vehicle-card");
const side = await page.locator("#tabs").boundingBox();
const content = await page.locator("#app").boundingBox();
check("on an iPad the tabs are a sidebar down the left", side.x === 0 && side.height >= 800 && side.width < 300);
check("…with the page beside it, not under it", content.x >= side.x + side.width);
check("…and the brand name shows", await page.isVisible(".tabs-brand"));

report(app.errors);
await app.close();
