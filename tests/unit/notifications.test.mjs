import assert from "node:assert/strict";
import { garageEvents, planForDevice, isDue, localTime } from "../../notify/plan.js";
import { run, decode } from "../../notify/send.mjs";
let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log("  ✓", name); };

const today = new Date(2026, 11, 28, 12);
const day = (offset) => {
  const d = new Date(2026, 11, 28 + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const car = (extra = {}) => ({ id: "v1", name: "Car", odometerMiles: 50000, milesPerDay: 1, lastDoneByJob: {}, services: [], schedule: [], ...extra });
const oil = (miles, extra) => car({ schedule: [{ id: "s", title: "Oil", everyMiles: 5000 }], lastDoneByJob: { oil: { title: "Oil", servicedOn: day(-90), odometerMiles: 50000 - miles } }, usualShops: { oil: "Shop" }, ...extra });
const events = (vehicles, parts = []) => garageEvents({ vehicles, parts, serviceNames: [] }, today);
const plan = (device, list, on = today) => planForDevice(device, list, on);
const booked = (on, extra = {}) => ({ id: "b", title: "Brakes", status: "scheduled", committed: true, dueOn: on, ...extra });

await ok("nothing new is no message", () => {
  const first = plan({}, events([oil(5100)]));
  assert.equal(first.message.title, "Oil is overdue");
  assert.equal(plan({ seen: first.seen }, events([oil(5100)])).message, null);
});
await ok("due soon, then overdue, is told twice", () => {
  const soon = plan({}, events([oil(4800)]));
  assert.equal(soon.message.title, "Oil is due soon");
  assert.equal(plan({ seen: soon.seen }, events([oil(5100)])).message.title, "Oil is overdue");
});
await ok("planning a job that's due isn't news", () => {
  const before = plan({}, events([oil(5100)]));
  const planned = car({ services: [{ id: "p", title: "Oil", status: "scheduled", dueOn: day(-3) }] });
  assert.equal(plan({ seen: before.seen }, events([planned])).message, null);
});
await ok("a booked job: the day before, the day, and once after", () => {
  const seen = {};
  const titles = [];
  for (const offset of [-3, -1, 0, 1, 2]) {
    const at = new Date(2026, 11, 28 + offset, 12);
    const result = planForDevice({ seen: { ...seen } }, garageEvents({ vehicles: [car({ services: [booked(day(0), { shop: "Dave's" })] })], parts: [], serviceNames: [] }, at), at);
    Object.assign(seen, result.seen);
    titles.push(result.message?.title ?? null);
  }
  assert.deepEqual(titles, [null, "Tomorrow: Brakes", "Today: Brakes", "Did you finish Brakes?", null]);
});
await ok("only the device's own vehicles, and parts that fit them", () => {
  const list = events([oil(5100), oil(5100, { id: "v2", name: "Van" })], [
    { id: "a", name: "Wiper", quantity: 0, minQuantity: 1, vendor: "Amazon", fitsVehicleIds: ["v1"] },
    { id: "b", name: "Rags", quantity: 0, minQuantity: 1, vendor: "Amazon" },
  ]);
  const { message } = plan({ vehicleIds: ["v2"] }, list);
  assert.equal(message.title, "2 things for the garage");
  assert.match(message.body, /Overdue: Oil \(Van\)\nRunning low \(Amazon\): Rags$/);
});
await ok("one low part more at a store names just that part, and opens the list", () => {
  const parts = [{ id: "a", name: "Wiper", size: "24", quantity: 0, minQuantity: 1, vendor: "Amazon" }];
  const first = plan({}, events([car()], parts));
  parts.push({ id: "b", name: "Filter", quantity: 0, minQuantity: 1, vendor: "Amazon" });
  const second = plan({ seen: first.seen }, events([car()], parts));
  assert.deepEqual(second.message, { title: "Running low: buy at Amazon", body: "Filter", url: "./?parts&low" });
});
await ok("a wobble isn't news; coming back after a week is, so Not now returns", () => {
  const { seen } = plan({}, events([oil(4800)]));
  const at = (offset) => plan({ seen }, garageEvents({ vehicles: [oil(4800)], parts: [], serviceNames: [] }, new Date(2026, 11, 28 + offset, 12)), new Date(2026, 11, 28 + offset, 12)).message;
  assert.equal(at(3), null);
  assert.ok(at(14));
});
await ok("a long list is cut short", () => {
  const vehicles = Array.from({ length: 9 }, (_x, i) => oil(5100, { id: `v${i}`, name: `Car ${i}` }));
  const { message } = plan({}, events(vehicles));
  assert.equal(message.title, "9 things for the garage");
  assert.equal(message.body.split("\n").length, 6);
  assert.match(message.body, /and 4 more$/);
});

await ok("sent once a day, from the hour picked where the device is, or 7", () => {
  const at = new Date("2026-12-28T12:07:00Z");
  assert.equal(isDue({ timeZone: "America/New_York" }, at), true);
  assert.equal(isDue({ timeZone: "America/Chicago" }, at), false);
  assert.equal(isDue({ timeZone: "America/New_York", lastCheckedOn: "2026-12-28" }, at), false);
  assert.equal(isDue({ timeZone: "America/New_York", notifyHour: 18 }, at), false);
  assert.equal(isDue({ timeZone: "America/New_York", notifyHour: 18 }, new Date("2026-12-28T23:07:00Z")), true);
  assert.equal(isDue({ timeZone: "America/Chicago", notifyHour: 5 }, at), true);
  assert.equal(isDue({ timeZone: "nonsense" }, at), true);
  assert.equal(localTime("Asia/Tokyo", new Date("2026-12-28T20:00:00Z")).day, "2026-12-29");
});

const store = (devices) => {
  const log = { remembered: [], forgotten: [] };
  return { log, devices: async () => devices, garage: async () => ({ vehicles: [oil(5100)], parts: [], serviceNames: [] }), remember: async (id, data) => log.remembered.push([id, data]), forget: async (id) => log.forgotten.push(id) };
};
const at = new Date("2026-12-28T15:07:00Z");
const quiet = async (fn) => { const real = console.error; console.error = () => {}; try { return await fn(); } finally { console.error = real; } };
await ok("sends, remembers; a failure isn't remembered, so it's tried again; a dead address goes", async () => {
  const s = store([
    { id: "good", endpoint: "1", timeZone: "America/New_York" },
    { id: "good-again", endpoint: "1", timeZone: "America/New_York" },
    { id: "flaky", endpoint: "2", timeZone: "America/New_York" },
    { id: "gone", endpoint: "3", timeZone: "America/New_York" },
  ]);
  const sent = [];
  const counts = await quiet(() => run({ store: s, at, send: async (device) => {
    if (device.id === "flaky") throw Object.assign(new Error(), { statusCode: 500 });
    if (device.id === "gone") throw Object.assign(new Error(), { statusCode: 410 });
    sent.push(device.endpoint);
  } }));
  assert.deepEqual(sent, ["1"]);
  assert.equal(s.log.remembered.length, 1);
  assert.equal(s.log.remembered[0][1].day, "2026-12-28");
  assert.deepEqual(s.log.forgotten, ["gone"]);
  assert.deepEqual(counts, { devices: 3, sent: 1, quiet: 0, removed: 1, failed: 1 });
});
await ok("what's waiting for approval goes to the owner alone, once, and in the daytime", async () => {
  const owner = { id: "o", endpoint: "1", uid: "RgdrVXUcZRRC884Xbms7ixqmzqE2", timeZone: "America/New_York", lastCheckedOn: "2026-12-28", seen: {} };
  const row = { id: "s1", kind: "fillup", recordId: null, title: "Fill-up", vehicleName: "Odyssey", byEmail: "sam@example.com", status: "waiting", timesSent: 1 };
  const s = { ...store([owner, { ...owner, id: "m", endpoint: "2", uid: "someone" }]), submissions: async () => [row, { ...row, id: "s2", status: "declined" }] };
  const sent = [];
  const go = (when = at) => run({ store: s, at: when, send: async (device, message) => sent.push([device.id, message.title, message.body]) });
  await go(new Date("2026-12-28T06:07:00Z"));
  assert.equal(sent.length, 0);
  await go();
  await go();
  assert.deepEqual(sent, [["o", "Waiting for your approval", "New fill-up (Odyssey), from sam"]]);
  assert.deepEqual(s.log.remembered[0][1].day, "2026-12-28");
  row.timesSent = 2;
  await go();
  assert.equal(sent.length, 2);
});
await ok("a test goes to everyone and changes nothing", async () => {
  const s = store([{ id: "a", endpoint: "1", timeZone: "America/New_York", lastCheckedOn: "2026-12-28" }]);
  const sent = [];
  await run({ store: s, at, test: true, send: async (_device, message) => sent.push(message.body) });
  assert.match(sent[0], /^Test/);
  assert.deepEqual(s.log.remembered, []);
});
await ok("reads Firestore's own format", () => {
  assert.deepEqual(decode({ mapValue: { fields: { a: { integerValue: "3" }, b: { arrayValue: {} }, c: { nullValue: null } } } }), { a: 3, b: [], c: null });
});
console.log(`${passed} passed`);
