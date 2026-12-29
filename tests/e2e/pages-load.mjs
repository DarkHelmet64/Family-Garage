// Every page gets past "Loading…" and shows its own content: opened straight
// from its address, reached by tapping through the app, reached with Back,
// and tapped through faster than it can load. Moving between pages mustn't
// reload the app -- that's what made every tab slow -- nor leave the last
// page's listeners running. And a stalled local copy of the database, which
// is what a page stuck for good looks like, is recovered from.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const FIXTURE = fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url));
const root = (file) => readFileSync(new URL(`../../${file}`, import.meta.url), "utf8");
const LIMIT_MS = 5000;

const PAGES = [
  { name: "Garage", address: "", shows: "Blue Odyssey", tab: "garage" },
  { name: "Service", address: "?service", shows: "Brake pads", tab: "service" },
  { name: "Inventory", address: "?parts", shows: "Oil filter", tab: "inventory" },
  { name: "History", address: "?history", shows: "Oil change", tab: "history" },
  { name: "Purchases", address: "?purchases", shows: "Purchases", tab: "inventory" },
  { name: "Service names", address: "?names", shows: "Tire rotation", tab: "service" },
  { name: "Add a vehicle", address: "?new", shows: "Add vehicle", tab: "garage" },
  { name: "Vehicle", address: "?vehicle=v1", shows: "Blue Odyssey", tab: "garage" },
  { name: "Vehicle schedule", address: "?vehicle=v1&schedule", shows: "State inspection", tab: "service" },
];
const byName = Object.fromEntries(PAGES.map((page) => [page.name, page]));

const { page, base, errors, close } = await launchApp(FIXTURE);

const loaded = ({ address, shows, tab }) =>
  page
    .waitForFunction(
      ([address, shows, tab]) => {
        const app = document.getElementById("app");
        return (
          location.search === address &&
          app.innerText.includes(shows) &&
          ![...app.querySelectorAll(".loading")].some((el) => el.offsetParent) &&
          document.querySelector('#tabs [aria-current="page"]')?.dataset.tab === tab
        );
      },
      [address, shows, tab],
      { timeout: LIMIT_MS }
    )
    .then(() => true, () => false);

for (const target of PAGES) {
  await page.goto(base + target.address);
  check(`${target.name} loads from its address`, await loaded(target));
}

// Tapping through the app, all in one load of it.
await page.goto(base);
await loaded(byName.Garage);
await page.evaluate(() => { window.__sameLoad = true; });
const garageListeners = await page.evaluate(() => window.__listeners.length);
const tab = (key) => page.click(`#tabs [data-tab="${key}"]`);
const taps = [
  ["Service", () => tab("service")],
  ["Inventory", () => tab("inventory")],
  ["Purchases", () => page.click('[data-act="view-purchases"]')],
  ["Inventory", () => page.click(".back-link")],
  ["History", () => tab("history")],
  ["Garage", () => tab("garage")],
  ["Vehicle", () => page.click(".vehicle-row >> nth=0")],
  ["Vehicle schedule", () => page.click('[data-act="open-schedule"]')],
  ["Vehicle", () => page.click(".back-link")],
  ["Service", () => tab("service")],
  ["Service names", () => page.click('a[href="?names"]')],
  ["Garage", () => tab("garage")],
];
for (const [name, tap] of taps) {
  await tap();
  check(`${name} loads when tapped`, await loaded(byName[name]));
}
check("tapping between pages never reloads the app", await page.evaluate(() => window.__sameLoad === true));
check("only the page on screen is still listening", (await page.evaluate(() => window.__listeners.length)) === garageListeners);

await page.goBack();
check("Back returns to the last page", await loaded(byName["Service names"]));
await page.goBack();
check("Back again goes one further", await loaded(byName.Service));
await page.goForward();
check("Forward works too", await loaded(byName["Service names"]));

// A button acts once however many pages have come and gone since.
await tab("inventory");
await loaded(byName.Inventory);
await page.click('[data-act="log-purchase"][data-id="p1"]');
await page.waitForSelector(".modal");
check("a button on a revisited page opens one sheet", (await page.locator(".overlay").count()) === 1);
await page.evaluate(() => document.querySelector('#tabs [data-tab="history"]').click());
check("a sheet left open doesn't follow to the next page", (await loaded(byName.History)) && (await page.locator(".overlay").count()) === 0);

// Faster than the pages can load.
await page.evaluate(() => {
  for (let round = 0; round < 5; round++) {
    for (const key of ["service", "inventory", "history", "garage"]) document.querySelector(`#tabs [data-tab="${key}"]`).click();
  }
  document.querySelector('#tabs [data-tab="service"]').click();
});
check("rapid tapping lands on the last page tapped", await loaded(byName.Service));
check("still without reloading", await page.evaluate(() => window.__sameLoad === true));

// The connection dies while the app is put away, with the page already drawn:
// coming back restarts it, without a reload.
await page.evaluate(() => {
  window.__restarts = 0;
  window.__serverSilent = true;
});
await page.unroute("https://firestore.googleapis.com/**").catch(() => {});
await page.route("https://firestore.googleapis.com/**", (route) =>
  route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "{}" })
);
await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
const restarted = await page.waitForFunction(() => window.__restarts === 1 && !window.__serverSilent, null, { timeout: 12000 }).then(() => true, () => false);
check("coming back to a dead connection restarts it", restarted && (await page.evaluate(() => window.__sameLoad === true)));

// What an iPad did: opened with the connection already dead. The vehicles draw
// from the local copy while what waits for the server doesn't -- until the
// connection is restarted.
const deadOnOpening = async (address, shows) => {
  const run = await launchApp(FIXTURE);
  await run.page.addInitScript(() => { window.__serverSilent = true; });
  await run.page.route("https://firestore.googleapis.com/**", (route) =>
    route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "{}" })
  );
  await run.page.goto(run.base + address);
  const ok = await run.page
    .waitForFunction(
      (shows) => document.getElementById("app").innerText.includes(shows) && ![...document.querySelectorAll("#app .loading")].some((el) => el.offsetParent),
      shows,
      { timeout: 9000 }
    )
    .then(() => true, () => false);
  errors.push(...run.errors);
  await run.close();
  return ok;
};
const [attention, service, history] = await Promise.all([deadOnOpening("", "Oil change"), deadOnOpening("?service", "Brake pads"), deadOnOpening("?history", "Oil change")]);
check("Needs attention loads though the connection was dead on opening", attention);
check("Service does too", service);
check("and History", history);

// The local copy stalls: nothing the app asks for is ever answered, though
// the database itself is fine. It starts over without the local copy.
const stalled = async (reachable) => {
  const run = await launchApp(FIXTURE);
  await run.page.addInitScript(() => {
    if (sessionStorage.getItem("skipLocalCopy") !== "1") window.__neverAnswer = true;
  });
  if (reachable) {
    await run.page.route("https://firestore.googleapis.com/**", (route) =>
      route.fulfill({ status: 200, contentType: "application/json", headers: { "access-control-allow-origin": "*" }, body: "{}" })
    );
  }
  await run.page.goto(`${run.base}?service`);
  return run;
};
const [recovers, offline] = await Promise.all([stalled(true), stalled(false)]);
await Promise.all([
  recovers.page
    .waitForFunction(() => document.getElementById("app").innerText.includes("Brake pads"), null, { timeout: 16000 })
    .then(() => true, () => false)
    .then(async (ok) => check("a stalled local copy is recovered from by itself", ok && (await recovers.page.evaluate(() => window.__withoutLocalCopy === true)))),
  offline.page
    .waitForSelector("[data-reload]", { timeout: 18000 })
    .then(() => true, () => false)
    .then((ok) => check("with the database out of reach it says so and offers Reload", ok)),
]);
errors.push(...recovers.errors, ...offline.errors);

// Preloading a version other than the one imported would download both.
const sdk = (text) => [...new Set(text.match(/firebasejs\/[\d.]+\/firebase-\w+\.js/g))].sort().join();
check("index.html preloads the same Firebase files app.js imports", sdk(root("index.html")) === sdk(root("app.js") + root("signin.js")));

await Promise.all([close(), recovers.close(), offline.close()]);
report(errors);
