// A part's history against its count: what adds up, and what doesn't and why.
import { partLedger } from "../../stats.js";
let failed = 0;
const check = (name, ok) => { console.log(`${ok ? "PASS" : "FAIL"} - ${name}`); if (!ok) failed++; };
const done = (on, quantity, more = {}) => ({ id: on, vehicleId: "v1", status: "done", servicedOn: on, title: "Job", parts: [{ partId: "p", name: "F", quantity, unit: "each" }], ...more });
const bought = (on, quantity, more = {}) => ({ id: "b" + on, partId: "p", kind: "bought", purchasedOn: on, quantity, ...more });
const part = (quantity, more = {}) => ({ id: "p", name: "Cabin air filter", unit: "each", quantity, ...more });

// The real one: two bought, two used, one bought, and one more logged but never counted.
const log = [bought("2026-08-31", 2), bought("2026-11-12", 1), bought("2026-09-30", 1, { change: 1 })];
const jobs = [done("2026-09-04", 1), done("2026-09-01", 1)];
let l = partLedger(part(1), log, jobs);
check("runs in date order, with what each left", l.rows.map((r) => r.leaves).join() === "2,1,0,1,2");
check("the count is one short of the history", l.total === 2 && l.gap === -1);
check("which isn't a missing starting amount", !l.noStart);
check("and once it matches there's no gap", partLedger(part(2), log, jobs).gap === 0);

l = partLedger(part(5), [], [done("2026-09-01", 1)]);
check("used but never logged as had: started with 6", l.noStart && l.gap === 6);
check("a recount means it isn't only the start that's missing", !partLedger(part(5), [{ id: "r", partId: "p", kind: "recount", change: 1, purchasedOn: "2026-10-01" }], []).noStart);
l = partLedger(part(5), [{ id: "s", partId: "p", kind: "start", change: 6, purchasedOn: "2026-09-01" }], [done("2026-09-01", 1)]);
check("a starting amount comes first on its day, and settles it", l.gap === 0 && l.rows[0].leaves === 6);

check("a job's own log entry isn't counted twice", partLedger(part(1), [bought("2026-08-01", 2), { id: "j", partId: "p", kind: "job", change: -1, vehicleId: "v1", purchasedOn: "2026-09-01" }], [done("2026-09-01", 1)], new Set(["v1"])).gap === 0);
check("unless its vehicle, and so its record, is gone", partLedger(part(1), [bought("2026-08-01", 2), { id: "j", partId: "p", kind: "job", change: -1, vehicleId: "old", purchasedOn: "2026-09-01" }], [], new Set(["v1"])).gap === 0);
check("what the shop supplied never counts", partLedger(part(2), [bought("2026-08-01", 2)], [done("2026-09-01", 1, { partsFrom: "shop" })]).gap === 0);
const open = { id: "o", vehicleId: "v1", status: "scheduled", dueOn: "2027-01-01", title: "Job", partsNeeded: [{ partId: "p", quantity: 1, unit: "each" }] };
check("a scheduled job has taken its parts", partLedger(part(1), [bought("2026-08-01", 2)], [{ ...open, committed: true }]).gap === 0);
check("a planned one hasn't", partLedger(part(2), [bought("2026-08-01", 2)], [open]).gap === 0);
check("a job recorded in gallons comes off ounces", partLedger(part(64, { unit: "oz" }), [bought("2026-08-01", 128)], [done("2026-09-01", 0.5, { parts: [{ partId: "p", quantity: 0.5, unit: "gal" }] })]).gap === 0);
check("a tool has no count to be wrong", partLedger(part(0, { kind: "tool" }), [bought("2026-08-01", 1, { change: 0 })], []).gap === 0);
if (failed) process.exit(1);
