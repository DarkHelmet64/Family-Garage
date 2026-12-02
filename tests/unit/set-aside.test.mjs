import { consumedBy, neededBy, setAsideByPart, legacyReservedByPart, freeQuantity, isLowStock, shelfShortages } from "../../stats.js";
import assert from "node:assert/strict";
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("  ✓", name); };

ok("a finished job has used its parts; a booked one hasn't used anything yet", () => {
  const done = { status: "done", parts: [{ partId: "p1", quantity: 2 }], partsNeeded: [{ partId: "p1", quantity: 99 }] };
  const booked = { status: "scheduled", partsNeeded: [{ partId: "p1", quantity: 3 }] };
  assert.deepEqual(consumedBy(done), [{ partId: "p1", quantity: 2 }]);
  assert.deepEqual(consumedBy(booked), []);
  assert.deepEqual(neededBy(booked), [{ partId: "p1", quantity: 3 }]);
  assert.deepEqual(neededBy(done), []);
});

ok("every booked job sets its parts aside, however it was booked", () => {
  const services = [
    { status: "scheduled", reserved: true, partsNeeded: [{ partId: "p1", quantity: 2 }] },
    { status: "scheduled", partsNeeded: [{ partId: "p1", quantity: 3 }, { partId: "p2", quantity: 1 }] },
    { status: "done", parts: [{ partId: "p1", quantity: 10 }] },
  ];
  const totals = setAsideByPart(services);
  assert.equal(totals.get("p1"), 5);
  assert.equal(totals.get("p2"), 1);
});

ok("only jobs booked the old way had their parts taken at booking", () => {
  const services = [
    { status: "scheduled", reserved: true, partsNeeded: [{ partId: "p1", quantity: 2 }] },
    { status: "scheduled", partsNeeded: [{ partId: "p1", quantity: 3 }] },
    { status: "done", reserved: true, parts: [{ partId: "p1", quantity: 9 }] },
  ];
  assert.equal(legacyReservedByPart(services).get("p1"), 2);
});

ok("free is the shelf less what's set aside", () => {
  const part = { id: "p1", quantity: 8 };
  assert.equal(freeQuantity(part, new Map([["p1", 5]])), 3);
  assert.equal(freeQuantity(part), 8);
});

ok("running low goes by what's free", () => {
  const part = { id: "p1", quantity: 8, minQuantity: 5 };
  assert.equal(isLowStock(part), false);
  assert.equal(isLowStock(part, new Map([["p1", 5]])), true);
});

ok("the buy list counts what booked jobs have set aside", () => {
  const parts = [{ id: "p1", name: "Oil", quantity: 8, minQuantity: 5, unit: "qt" }];
  const [need] = shelfShortages(parts, new Map([["p1", 5]]));
  assert.equal(need.quantity, 3);
  assert.equal(need.onShelf, 8);
  assert.equal(need.setAside, 5);
  assert.equal(need.short, 2);
  assert.equal(need.negative, false, "set aside past the shelf is a shortage, not a wrong count");
});

ok("malformed parts lists count as nothing", () => {
  assert.deepEqual(neededBy({ status: "scheduled", partsNeeded: "oil" }), []);
  assert.deepEqual(consumedBy({ status: "done", parts: [null, { partId: "p1", quantity: 1 }] }), [{ partId: "p1", quantity: 1 }]);
  assert.equal(setAsideByPart([{ status: "scheduled", partsNeeded: [null, "x", { partId: "p1", quantity: 2 }] }]).get("p1"), 2);
  assert.equal(setAsideByPart(undefined).size, 0);
});

console.log(`\n${passed} assertions passed`);
