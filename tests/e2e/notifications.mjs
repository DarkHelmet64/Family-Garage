// More > Notifications: turning them on, choosing vehicles, turning them off,
// and what a device that can't have them is told. A headless browser has no
// push service and shows no notifications, so those two are stand-ins; the
// service worker's side is in tests/unit/service-worker-push.test.mjs.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");
const app = await launchApp(FIXTURE, { viewport: { width: 390, height: 844 } });
const { page, base } = app;
await page.addInitScript(() => {
  const make = () => ({
    toJSON: () => ({ endpoint: localStorage.getItem("fake-endpoint"), keys: { p256dh: "p", auth: "a" } }),
    unsubscribe: async () => localStorage.removeItem("fake-endpoint"),
  });
  PushManager.prototype.getSubscription = async () => (localStorage.getItem("fake-endpoint") ? make() : null);
  PushManager.prototype.subscribe = async (options) => {
    window.__keyLength = options.applicationServerKey.length;
    localStorage.setItem("fake-endpoint", "https://push.example/1");
    return make();
  };
  ServiceWorkerRegistration.prototype.showNotification = async (title) => (window.__shown = title);
  Notification.requestPermission = async () => "granted";
  Object.defineProperty(Notification, "permission", { get: () => (localStorage.getItem("deny") ? "denied" : "granted") });
});
const devices = () => page.evaluate(() => window.__db.devices || []);
const openSettings = async () => {
  await page.click("#more-btn");
  await page.click('.picker-option:has-text("Notifications")');
  await page.waitForSelector(".modal");
};
const visit = async () => {
  await page.goto(base, { waitUntil: "networkidle" });
  await page.waitForSelector(".vehicle-row");
  await page.waitForTimeout(300);
};

await visit();
await openSettings();
check("every vehicle starts ticked", (await page.locator('.modal [data-check="vehicleIds"]:checked').count()) === 2);
await page.click('.modal button:text-is("Turn on")');
await page.waitForTimeout(500);
let [device] = await devices();
check("turning on saves this device's address and time zone", device?.endpoint === "https://push.example/1" && device.keys.auth === "a" && !!device.timeZone);
check("…for every vehicle, later ones too", device.vehicleIds === null);
check("…at 7 AM unless changed", device.notifyHour === 7);
check("…signed up with the real public key", (await page.evaluate(() => window.__keyLength)) === 65);
check("…and says so with a notification", (await page.evaluate(() => window.__shown)) === "Notifications are on");

await visit();
await openSettings();
check("opened again, it says they're on", /They're on for this device/.test(await page.locator(".modal").innerText()));
await page.locator('.modal .check-chip:has-text("Red Tacoma")').click();
await page.selectOption("#field-notifyHour", { label: "6 PM" });
await page.click('.modal button:text-is("Save")');
await page.waitForTimeout(300);
[device] = await devices();
check("a device can follow just one vehicle", device.vehicleIds?.join() === "v1" && (await devices()).length === 1);
check("…and pick its own time", device.notifyHour === 18);

await page.evaluate(() => localStorage.setItem("fake-endpoint", "https://push.example/2"));
await visit();
check("a new address from the browser is picked up on opening", (await devices())[0].endpoint === "https://push.example/2");

await openSettings();
await page.click('.modal button:text-is("Turn off on this device")');
await page.waitForTimeout(400);
check("turning off forgets the device", (await devices()).length === 0 && (await page.evaluate(() => localStorage.getItem("fake-endpoint"))) === null);

await page.evaluate(() => localStorage.setItem("deny", "1"));
await openSettings();
check("blocked in settings says how to fix it", /blocked for Family Garage/.test(await page.locator(".modal").innerText()));

report(app.errors);
await app.close();
