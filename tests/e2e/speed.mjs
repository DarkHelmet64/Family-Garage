// Every page, over a slow connection, with several times the records a family
// garage has. Each read takes LATENCY_MS, so a page that asks for things one
// after another instead of together, or slows down as history builds up, runs
// past its limit. Reads are counted too: they're what the free plan limits.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { fileURLToPath } from "node:url";

const FIXTURE = fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url));
const LATENCY_MS = 300;
// Three waits on the connection, plus drawing -- with room for a slow runner.
const LIMIT_MS = 3 * LATENCY_MS + 1100;

const { page, base, errors, close } = await launchApp(FIXTURE);
await page.goto(base);
await page.waitForSelector(".vehicle-card");
await page.evaluate(() => {
  const store = window.__db;
  const day = (ago) => new Date(Date.now() - ago * 86400000).toISOString().slice(0, 10);
  for (const vehicle of ["v1", "v2"]) {
    store[`vehicles/${vehicle}/fillups`] = Array.from({ length: 800 }, (_, i) => ({
      id: `${vehicle}f${i}`, filledOn: day((800 - i) * 5), odometerMiles: 1000 + i * 300, gallons: 12, totalCents: 4000, fullTank: true,
    }));
    store[`vehicles/${vehicle}/services`].push(
      ...Array.from({ length: 200 }, (_, i) => ({
        id: `${vehicle}s${i}`, title: "Oil change", status: "done", servicedOn: day((200 - i) * 20), odometerMiles: 1000 + i * 1200,
        items: [{ title: "Oil change", costCents: 5000, notes: null }], costCents: 5000,
      }))
    );
  }
  store.parts.push(...Array.from({ length: 100 }, (_, i) => ({ id: `x${i}`, name: `Part ${i}`, quantity: 3, unit: "each", stockModel: 2 })));
  sessionStorage.setItem("family-garage-test-standard", JSON.stringify(store));
});
await page.addInitScript((ms) => { window.__latency = ms; }, LATENCY_MS);

const settled = () =>
  page
    .waitForFunction(() => {
      const app = document.getElementById("app");
      return document.getElementById("tabs") && app.children.length && ![...app.querySelectorAll(".loading")].some((el) => el.offsetParent);
    }, null, { timeout: 15000, polling: 20 })
    .then(() => true, () => false);

for (const [name, address] of [["Garage", ""], ["Service", "?service"], ["Inventory", "?parts"], ["History", "?history"], ["Vehicle", "?vehicle=v1"], ["Schedule", "?vehicle=v1&schedule"], ["Service names", "?names"]]) {
  const started = Date.now();
  await page.goto(base + address);
  const ok = await settled();
  const took = Date.now() - started;
  console.log(`${name}: ${took} ms`);
  check(`${name} opens within ${LIMIT_MS} ms`, ok && took <= LIMIT_MS);
}

const total = () => page.evaluate(() => ["getDocs", "onSnapshot"].reduce((sum, kind) => sum + Object.values(window.__reads[kind]).reduce((a, b) => a + b, 0), 0));
await page.goto(base);
await settled();
for (const tab of ["service", "inventory", "history", "garage"]) {
  const before = await total();
  const started = Date.now();
  await page.click(`#tabs [data-tab="${tab}"]`);
  const ok = await settled();
  const took = Date.now() - started;
  const reads = (await total()) - before;
  console.log(`tap ${tab}: ${took} ms, ${reads} queries`);
  check(`tapping ${tab} shows it within ${LIMIT_MS} ms`, ok && took <= LIMIT_MS);
  check(`tapping ${tab} asks for no more than 12 things`, reads <= 12);
}

await close();
report(errors);
