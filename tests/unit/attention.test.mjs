import { attentionItems, historySummary, partsForJob, jobsToSchedule } from "../../stats.js";
import assert from "node:assert/strict";
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("  ✓", name); };

const today = new Date(2026, 11, 28);
const day = (offset) => {
  const d = new Date(2026, 11, 28 + offset);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};
const done = (title, on, miles, shop = "Home") => ({ status: "done", title, items: [{ title }], servicedOn: on, odometerMiles: miles, shop });
const car = (extra = {}) => ({ id: "v1", name: "Car", odometerMiles: 50000, milesPerDay: 20, lastDoneByJob: {}, services: [], schedule: [], ...extra });
const items = (vehicle, more = {}) => attentionItems({ vehicles: [vehicle], today, ...more });
const types = (list) => list.map((item) => item.type);
const last = (title, on, miles) => ({ [title.toLowerCase()]: { title, servicedOn: on, odometerMiles: miles } });

ok("nothing to do is an empty list", () => assert.deepEqual(items(car()), []));

ok("a booked job past its day comes first, and asks to be marked done", () => {
  const [item] = items(car({ services: [{ id: "a", title: "Brakes", status: "scheduled", committed: true, dueOn: day(-1) }] }));
  assert.equal(item.type, "past");
  assert.equal(item.group, 0);
});
ok("booked today or within the week is Now; later waits", () => {
  const at = (n) => items(car({ services: [{ id: "a", title: "Brakes", status: "scheduled", committed: true, dueOn: day(n) }] }))[0];
  assert.deepEqual([at(0).type, at(0).group, at(7).group, at(8).group], ["booked", 0, 0, 2]);
});

const plan = (extra) => ({ id: "a", title: "Brakes", status: "scheduled", partsNeeded: [{ partId: "p", name: "Pads", quantity: 2 }], ...extra });
ok("a plan short of parts says how short; with them it's ready", () => {
  const short = items(car({ services: [plan()] }), { parts: [{ id: "p", name: "Pads", quantity: 0.5 }] }).find((i) => i.type === "short");
  assert.equal(short.short[0].short, 1.5);
  assert.ok(types(items(car({ services: [plan()] }), { parts: [{ id: "p", name: "Pads", quantity: 2 }] })).includes("ready"));
});
ok("a shop's plan is never short", () => assert.ok(!types(items(car({ services: [plan({ partsFrom: "shop" })] }), { parts: [{ id: "p", name: "Pads", quantity: 0 }] })).includes("short")));
ok("an overdue plan isn't hidden under When you get a chance", () => {
  assert.equal(items(car({ services: [plan({ dueOn: day(-3), partsNeeded: [] })] }))[0].group, 0);
  assert.equal(items(car({ services: [plan({ partsNeeded: [] })] }))[0].group, 2);
});

const oil = { id: "s1", title: "Replace oil", everyMiles: 5000, everyMonths: null };
const filter = { id: "f", name: "Oil filter", quantity: 1, fitsVehicleIds: ["v1"] };
const motor = { id: "o", name: "Motor oil", quantity: 0, minQuantity: null, fitsVehicleIds: ["v1"] };
const dueCar = (miles, extra = {}) => car({ schedule: [oil], lastDoneByJob: last("Replace oil", day(-100), 50000 - miles), ...extra });
const due = (vehicle, parts = []) => items(vehicle, { parts }).find((item) => item.type === "due");
ok("overdue, due by miles, and due by the pace it's driven", () => {
  assert.equal(due(dueCar(5000)).overdue, true);
  assert.equal(due(dueCar(4600)).overdue, false);
  assert.equal(due(dueCar(4450)).overdue, false, "550 mi at 20 a day is under a month");
  assert.equal(due(dueCar(4300)), undefined, "700 mi is over a month");
});
ok("an oil change at home checks oil and filter", () => {
  assert.deepEqual(due(dueCar(5000), [filter, motor]).parts.map(({ part }) => part.name).sort(), ["Motor oil", "Oil filter"]);
  assert.equal(due(dueCar(5000), [motor]).noFilter, true);
});
ok("one a shop does checks nothing and never nags about a filter", () => {
  const list = items(dueCar(5000, { usualShops: { "replace oil": "Smedleys" } }));
  const item = list.find((i) => i.type === "due");
  assert.equal(item.shop, "Smedleys");
  assert.deepEqual([item.parts, item.noFilter], [[], false]);
  assert.ok(!types(list).includes("missing"));
  assert.ok(types(items(dueCar(5000))).includes("missing"));
});
ok("the schedule entry's own parts win over a guess", () => {
  const [row] = partsForJob(car(), { ...oil, partsNeeded: [{ partId: "f", quantity: 1 }] }, { parts: [filter, motor] });
  assert.equal(row.part.id, "f");
  assert.equal(row.need, 1);
});
ok("checks use no parts, and a half-matching name isn't a match", () => {
  const vehicle = car({ schedule: [{ id: "x", title: "Added Seafoam to fuel system" }, { id: "y", title: "Check brake pads" }] });
  const parts = [{ id: "i", name: "Fuel injector cleaner", fitsVehicleIds: ["v1"] }, { id: "b", name: "Brake pads", fitsVehicleIds: ["v1"] }];
  for (const entry of vehicle.schedule) assert.deepEqual(partsForJob(vehicle, entry, { vehicles: [vehicle], parts }), []);
});

ok("never-logged entries are one row, not made-up overdue dates", () => {
  const list = items(car({ year: 2010, schedule: [oil, { id: "s2", title: "Tire rotation", everyMonths: 6 }] }), { parts: [filter, { ...motor, quantity: 5 }] });
  assert.deepEqual(types(list), ["never"]);
  assert.equal(list[0].titles.length, 2);
});

ok("Not now hides it until its day, then it's back", () => {
  const key = "due:replace oil";
  assert.equal(due(dueCar(5000, { snoozed: { [key]: day(1) } })), undefined);
  assert.ok(due(dueCar(5000, { snoozed: { [key]: day(0) } })));
});
ok("shopping is one row per store; a part put off drops out", () => {
  const parts = [
    { id: "1", name: "A", quantity: 0, minQuantity: 1, vendor: "Menards" },
    { id: "2", name: "B", quantity: 0, minQuantity: 1, vendor: "Menards" },
    { id: "3", name: "C", quantity: 0, minQuantity: 1, vendor: "Amazon", shopSnoozedUntil: day(3) },
  ];
  const shops = items(car(), { parts }).filter((i) => i.type === "shop");
  assert.deepEqual(shops.map((i) => [i.store, i.needs.length]), [["Menards", 2]]);
});

const fills = (count, gap, gallons, startMiles = 0) =>
  Array.from({ length: count }, (_x, i) => ({ id: String(i), filledOn: day((i - count) * gap), odometerMiles: startMiles + i * 300, gallons: typeof gallons === "function" ? gallons(i) : gallons, totalCents: 4000, fullTank: true }));
ok("MPG down 15% over three tanks is flagged; a steady one isn't", () => {
  assert.equal(historySummary([], fills(14, 7, 12)).mpgDrop, null);
  const drop = historySummary([], fills(14, 7, (i) => (i >= 11 ? 15 : 12))).mpgDrop;
  assert.equal(drop.percent, 20);
});
ok("a gap well past the usual one between fill-ups is flagged", () => {
  const gas = (ago) => items(car({ usualFillGapDays: 7, lastFilledOn: day(-ago) })).some((i) => i.type === "gas");
  assert.deepEqual([gas(14), gas(15)], [false, true]);
  assert.equal(historySummary([], fills(8, 7, 12)).usualFillGapDays, 7);
});

ok("usual shop is most of the last three", () => {
  const shops = (...where) => historySummary(where.map((shop, i) => done("Replace oil", day(i * 90 - 900), 1000 * i, shop)), []).usualShops["replace oil"];
  assert.equal(shops("Home", "Smedleys", "Smedleys", "Home"), "Smedleys");
  assert.equal(shops("Smedleys", "Home", "Home"), undefined);
});
ok("jobs done three times that aren't scheduled are offered at their real pace", () => {
  const services = [0, 1, 2, 3].map((i) => done("Tire rotation", day(i * 91 - 400), 10000 + i * 4600));
  const vehicle = car({ ...historySummary(services, []) });
  assert.deepEqual(jobsToSchedule(vehicle), [{ title: "Tire rotation", count: 4, everyMiles: 4500, everyMonths: 3 }]);
  assert.deepEqual(jobsToSchedule({ ...vehicle, schedule: [{ title: "tire rotation" }] }), []);
  assert.deepEqual(historySummary(services.slice(0, 2), []).frequentJobs, []);
});

console.log(`${passed} passed`);
