// ---------------------------------------------------------------------------
// Fuel economy + service math
//
// Kept free of Firestore and the DOM so the rules here are easy to read (and to
// try out in a console): everything takes plain objects and returns numbers.
// ---------------------------------------------------------------------------

import { daysUntil, addMonthsISO, isoToDate } from "./format.js";

// Odometer is the honest ordering key -- someone entering a receipt they found
// in the glovebox gets slotted into the right place in the sequence regardless
// of when they typed it in. Date only breaks ties.
export function sortFillupsAscending(fillups) {
  return [...fillups].sort((a, b) => {
    if (a.odometerMiles !== b.odometerMiles) return a.odometerMiles - b.odometerMiles;
    return String(a.filledOn || "").localeCompare(String(b.filledOn || ""));
  });
}

// The garage list can't afford to read every fill-up of every vehicle just to
// show one number, so each vehicle document carries a cached average written
// the last time anything changed. That cache is only as current as the maths
// that produced it -- so it's stamped with this, and a vehicle carrying an
// older stamp gets recomputed the next time the list is opened.
//
// Bump it whenever a change here would give an existing log a different answer.
//   1 - the original gallons-weighted average
//   2 - outliers left out of the average, best and worst
//   3 - also carries how far it's driven a day and when each job was last
//       done, so the garage's look-ahead needn't read every fill-up and
//       finished service to work them out
//   4 - also carries the date of the last fill-up, for the garage's fuel button
//   5 - also carries what Needs attention reads from the history: where each
//       job is usually done, jobs done often, a drop in MPG, and how many
//       days usually pass between fill-ups
export const STATS_VERSION = 5;

// ---------------------------------------------------------------------------
// Outliers
//
// A fuel log collects two kinds of strange number, and only one of them is
// interesting:
//
//   - Bad data. A fill-up that never got logged, which hands the next tank
//     twice the miles it earned and reads as double the MPG. Or a mistyped
//     odometer, which misses by an order of magnitude.
//   - Real driving. Towing a trailer, a winter of school runs, a road trip.
//     Genuinely unusual, genuinely yours, and it belongs in your numbers.
//
// The rule: a reading is bad data when it is at least double the 90th
// percentile of normal readings -- double, triple, quadruple or more. That is
// the shape of a missed fill-up, and it is out of reach of any real driving.
//
// Nothing is deleted or hidden. A flagged reading still appears in the log and
// the chart, says why it wasn't counted, and can be counted anyway with one tap.
// ---------------------------------------------------------------------------

// A hair under double, and deliberately so. When a fill-up goes unlogged, the
// next tank reports almost exactly twice the surrounding tanks -- so a strict
// "2× or more" test sits right on top of the very case it exists to catch, and
// whether it fires comes down to a rounding error in the last decimal. 1.9
// clears the boundary. Triple, quadruple and beyond are caught by the same
// test, being further out still.
const OUTLIER_MULTIPLE = 1.9;
const BASELINE_PERCENTILE = 0.9;

// Statistics need something to be a statistic about; with four readings,
// "unusual" doesn't mean anything yet.
const MIN_READINGS_FOR_STATS = 5;

// No car has ever done this. Unlike the rule above, this one doesn't need a
// baseline to compare against, so it catches a mistyped gallons figure on the
// very first tank.
const IMPLAUSIBLY_LOW_MPG = 5;

function percentile(values, p) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const position = p * (sorted.length - 1);
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  if (lower === upper) return sorted[lower];
  return sorted[lower] + (sorted[upper] - sorted[lower]) * (position - lower);
}

const median = (values) => percentile(values, 0.5);

// The 90th percentile of the readings at or below the median, rather than of
// every reading.
//
// Taken across the whole log, the percentile is inflated by the very readings
// it is meant to catch -- with five ordinary tanks and one missed fill-up, the
// missed one *is* the top of the range, and doubling it puts the bar out of
// reach. Even in a clean log of twenty-odd readings, the 90th percentile sits
// near the best tank a vehicle has ever managed, and a missed fill-up is double
// the *typical* tank, not double the best one. Measuring from the bottom half
// gives a baseline no outlier can contaminate.
function baselineMpg(values) {
  const mid = median(values);
  if (mid === null) return null;
  const normal = values.filter((v) => v <= mid);
  return percentile(normal, BASELINE_PERCENTILE);
}

export const OUTLIER_REASONS = {
  low: "too low to be real — check the odometer",
  manual: "you left this one out",
};

export const outlierHighReason = (multiple) =>
  `${multiple}× this vehicle's usual — a missed fill-up?`;

// Decides which readings count, marking each entry with `counted` and, when it
// isn't, why. Manual choices always win over the automatic ones.
export function flagOutliers(entries) {
  const readings = entries.filter((e) => e.mpg !== null);

  // An automatic judgement is only made about readings nobody has ruled on, so
  // one deliberately-included oddity can't drag the baseline around.
  const automatic = readings.filter((e) => e.countTowardMpg === undefined || e.countTowardMpg === null);
  const values = automatic.map((e) => e.mpg);
  const baseline = values.length >= MIN_READINGS_FOR_STATS ? baselineMpg(values) : null;
  const ceiling = baseline ? baseline * OUTLIER_MULTIPLE : null;

  for (const entry of readings) {
    if (entry.countTowardMpg === true) {
      entry.counted = true;
      entry.excludedReason = null;
      continue;
    }
    if (entry.countTowardMpg === false) {
      entry.counted = false;
      entry.excludedReason = OUTLIER_REASONS.manual;
      continue;
    }

    if (entry.mpg < IMPLAUSIBLY_LOW_MPG) {
      entry.counted = false;
      entry.excludedReason = OUTLIER_REASONS.low;
      continue;
    }

    if (ceiling !== null && entry.mpg >= ceiling) {
      entry.counted = false;
      // Say how far out it is -- "3× this vehicle's usual" points at a missed
      // fill-up far better than the word "outlier" does.
      entry.excludedReason = outlierHighReason(Math.max(2, Math.round(entry.mpg / baseline)));
      continue;
    }

    entry.counted = true;
    entry.excludedReason = null;
  }

  return entries;
}

// MPG for one fill-up is the miles driven since the tank was last *full*,
// divided by every gallon put in since that point (this fill-up included --
// that fuel is what replaces what the drive burned).
//
// Partial fills therefore don't get an MPG of their own; their gallons roll
// into the next full tank, which is what keeps the numbers honest for anyone
// who tops off. The very first full tank has no baseline before it, so it has
// no MPG either.
export function computeFuelStats(fillups) {
  const entries = sortFillupsAscending(fillups).map((f) => ({
    ...f,
    mpg: null,
    pricePerGallonCents: f.gallons > 0 && f.totalCents > 0 ? f.totalCents / f.gallons : null,
  }));

  let baseline = null; // last full-tank entry
  let gallonsSince = 0;
  let costSince = 0;
  let costKnown = true;
  let trackedMiles = 0;
  let trackedGallons = 0;
  let trackedCostCents = 0;
  let pricedMiles = 0;

  for (const entry of entries) {
    if (baseline) {
      gallonsSince += entry.gallons;
      costSince += entry.totalCents || 0;
      if (!(entry.totalCents > 0)) costKnown = false;
    }
    if (!entry.fullTank) continue;

    if (baseline) {
      const miles = entry.odometerMiles - baseline.odometerMiles;
      if (miles > 0 && gallonsSince > 0) {
        entry.mpg = miles / gallonsSince;
        // Kept on the entry so that a reading dropped as an outlier takes its
        // miles, gallons and cost out of the totals with it -- otherwise the
        // average would still be quietly carrying the bad data.
        entry.segment = { miles, gallons: gallonsSince, costCents: costKnown ? costSince : null };
      }
    }
    baseline = entry;
    gallonsSince = 0;
    costSince = 0;
    costKnown = true;
  }

  flagOutliers(entries);

  const withMpg = entries.filter((e) => e.mpg !== null);
  const counted = withMpg.filter((e) => e.counted);
  for (const entry of counted) {
    trackedMiles += entry.segment.miles;
    trackedGallons += entry.segment.gallons;
    // A fill-up saved without its cost would read as free fuel, so a stretch
    // with one in it is left out of the cost per mile.
    if (entry.segment.costCents !== null) {
      trackedCostCents += entry.segment.costCents;
      pricedMiles += entry.segment.miles;
    }
  }
  const totalGallons = entries.reduce((sum, e) => sum + e.gallons, 0);
  const totalCostCents = entries.reduce((sum, e) => sum + (e.totalCents || 0), 0);
  const pricedGallons = entries.reduce((sum, e) => sum + (e.totalCents > 0 ? e.gallons : 0), 0);

  return {
    entries,
    summary: {
      count: entries.length,
      lastOdometerMiles: entries.length ? entries[entries.length - 1].odometerMiles : null,
      // Gallons-weighted, not an average of averages: 400 miles on 20 gallons
      // and 30 miles on 2 should read as one long run, not two equal samples.
      avgMpg: trackedGallons > 0 ? trackedMiles / trackedGallons : null,
      lastMpg: counted.length ? counted[counted.length - 1].mpg : null,
      bestMpg: counted.length ? Math.max(...counted.map((e) => e.mpg)) : null,
      worstMpg: counted.length ? Math.min(...counted.map((e) => e.mpg)) : null,
      readingCount: withMpg.length,
      excludedCount: withMpg.length - counted.length,
      trackedMiles,
      trackedGallons,
      trackedCostCents,
      // Only fuel inside a measured stretch has miles to divide by, so cost per
      // mile ignores fill-ups that aren't part of one yet.
      costPerMileCents: pricedMiles > 0 ? trackedCostCents / pricedMiles : null,
      avgPriceCents: pricedGallons > 0 ? totalCostCents / pricedGallons : null,
      // Totals are what was actually spent and pumped, so they count every
      // fill-up. Only the rates above -- the ones an outlier would distort --
      // leave anything out.
      totalGallons,
      totalCostCents,
      mpgSeries: withMpg.map((e) => ({ on: e.filledOn, mpg: e.mpg, counted: e.counted })),
    },
  };
}

// A service visit is one trip to the shop, and one trip usually covers several
// jobs. Those live in an `items` array; records written before that existed --
// or by the spreadsheet importer, one row at a time -- have a single job
// described by the record's own fields, so they're read as a one-item visit.
export function serviceItems(record) {
  if (Array.isArray(record.items) && record.items.length) return record.items;
  return [{ title: record.title || "", costCents: record.costCents ?? null, notes: record.notes || null }];
}

export function itemsTotalCents(items) {
  const total = items.reduce((sum, item) => sum + (item.costCents || 0), 0);
  return total || null;
}

// Every dollar spent at the shop, across every completed visit -- the fuel
// log's totals have a counterpart here so the two can be added together.
// Reads each record's own stored costCents rather than re-summing its items,
// since that figure already carries labor on top of them -- a whole-record
// cost, same as items themselves are, that recomputing from items alone
// would silently drop.
export function totalServiceCostCents(services) {
  return services
    .filter((record) => record.status === "done")
    .reduce((sum, record) => sum + (record.costCents || 0), 0);
}

// What a visit is called. Just the first job -- not "Oil change + 2 more".
//
// That count read well in a list and badly everywhere else it ended up: on a
// follow-up scheduled by a repeat interval, on the garage badge, and in the
// dropdown of previously used service names, where "+ 2 more" is not something
// anyone means to type. The history doesn't need it either, since a visit
// covering several jobs is headed by its date and shop and lists them
// underneath.
export function visitTitle(items) {
  const named = items.filter((item) => item.title);
  return named.length ? named[0].title : "Service";
}

// Titles saved while visits were named "Oil change + 2 more".
const DERIVED_TITLE = / \+ \d+ more$/;

export const looksDerived = (title) => DERIVED_TITLE.test(String(title || ""));
export const undoDerivedTitle = (title) => String(title || "").replace(DERIVED_TITLE, "");

// How close a scheduled service is, by whichever of its two triggers is nearer.
// "soon" is 30 days or 500 miles out -- close enough to book an appointment.
const SOON_DAYS = 30;
const SOON_MILES = 500;

export function serviceStatus(service, { odometerMiles = null, today = new Date() } = {}) {
  if (service.status === "done") return { key: "done", label: "Done" };

  const days = service.dueOn ? daysUntil(service.dueOn, today) : null;
  const milesLeft =
    service.dueOdometerMiles !== null &&
    service.dueOdometerMiles !== undefined &&
    odometerMiles !== null
      ? service.dueOdometerMiles - odometerMiles
      : null;

  const overdue = (days !== null && days < 0) || (milesLeft !== null && milesLeft <= 0);
  if (overdue) return { key: "overdue", label: "Overdue", days, milesLeft };

  const soon =
    (days !== null && days <= SOON_DAYS) || (milesLeft !== null && milesLeft <= SOON_MILES);
  if (soon) return { key: "soon", label: "Due soon", days, milesLeft };

  return { key: "scheduled", label: "Not due yet", days, milesLeft };
}

// Sorts the most pressing service to the top: overdue first, then due soon,
// then everything with a date or mileage still comfortably ahead.
const STATUS_RANK = { overdue: 0, soon: 1, scheduled: 2, done: 3 };

export function compareServices(a, b, ctx) {
  const rankA = STATUS_RANK[serviceStatus(a, ctx).key];
  const rankB = STATUS_RANK[serviceStatus(b, ctx).key];
  if (rankA !== rankB) return rankA - rankB;

  const dayA = a.dueOn ? daysUntil(a.dueOn, ctx.today) : Infinity;
  const dayB = b.dueOn ? daysUntil(b.dueOn, ctx.today) : Infinity;
  if (dayA !== dayB) return dayA - dayB;

  const odoA = a.dueOdometerMiles ?? Infinity;
  const odoB = b.dueOdometerMiles ?? Infinity;
  if (odoA !== odoB) return odoA - odoB;

  return String(a.title || "").localeCompare(String(b.title || ""));
}

// Running low is a shelf at or below the level you said to keep. With no level
// set, only actually running out counts.
// What sort of thing a shelf item is, which decides how it's counted:
//   count   - whole items: filters, bulbs, wiper blades
//   measure - bought in containers, used in amounts: oil, coolant, fluids
//   tool    - reusable: a torque wrench, jack stands -- never used up, so not
//             counted off the shelf at all, only logged where it's been used
// A part saved before kinds existed is measured if it was given a smaller
// unit to be used in, and counted otherwise -- exactly how it already behaved.
export function partKind(part) {
  if (part && ["count", "measure", "tool"].includes(part.kind)) return part.kind;
  return part && part.useUnit && part.useUnit !== part.unit && Number(part.unitsPerBuyUnit) > 0 ? "measure" : "count";
}

// What's free to use: what's physically on the shelf, less what booked jobs
// have set aside (see setAsideByPart). The shelf's own `quantity` is the
// physical count; nothing comes off it until a job is actually done.
export function freeQuantity(part, setAside = null) {
  return (Number(part.quantity) || 0) - ((setAside && setAside.get(part.id)) || 0);
}

// Running low goes by what's free, so a booked job still prompts a restock in
// time for it. `setAside` is optional; without it, the shelf count alone.
export function isLowStock(part, setAside = null) {
  // A tool isn't used up, so it's never running low.
  if (partKind(part) === "tool") return false;
  const floor = part.minQuantity == null ? 0 : Number(part.minQuantity);
  return freeQuantity(part, setAside) <= floor;
}

// The cabinet's own shopping list: every part whose free amount is at or
// below what you said to keep on hand, and how many to buy to get back there.
// Free is what's on the shelf less what booked jobs have set aside, so a job
// on the calendar counts against the shelf before it's done.
export function shelfShortages(parts, setAside = null) {
  return (parts || [])
    .filter((part) => isLowStock(part, setAside))
    .map((part) => {
      const onShelf = Number(part.quantity) || 0;
      const quantity = freeQuantity(part, setAside);
      const hasFloor = part.minQuantity != null;
      const floor = hasFloor ? Number(part.minQuantity) : 0;
      return {
        partId: part.id,
        name: part.name,
        unit: part.unit || "each",
        // What's free, and the physical count it comes from.
        quantity,
        onShelf,
        setAside: onShelf - quantity,
        // Nobody said how many to keep on hand, so there's nothing to count
        // up to beyond zero -- short only has a real number once a floor's
        // been set.
        floor: hasFloor ? floor : null,
        short: hasFloor ? Math.max(0, floor - quantity) : Math.max(0, -quantity),
        // A shelf count below zero is a different kind of problem than merely
        // being low: the count itself is wrong, not just thin.
        negative: onShelf < 0,
        modelNumber: part.modelNumber || null,
        size: part.size || null,
        vendor: part.vendor || null,
      };
    })
    // Negative first, regardless of how short anything else is -- a shelf
    // that's actively wrong outranks one that's merely running low.
    .sort((a, b) => b.negative - a.negative || b.short - a.short || String(a.name).localeCompare(String(b.name)));
}

// Which vendors are worth a filter chip on the To buy list -- every distinct
// one actually carried by something currently short, in the same worst-first
// order shelfShortages already sorted them into, so the chips read top to
// bottom the same way the list itself would. A part with no vendor set
// doesn't get a chip; there's nowhere to file it.
export function shortageVendors(shortages) {
  const seen = new Set();
  const vendors = [];
  for (const need of shortages || []) {
    if (need.vendor && !seen.has(need.vendor)) {
      seen.add(need.vendor);
      vendors.push(need.vendor);
    }
  }
  return vendors;
}

// A record's parts lists, filtered to real entries, so a hand-edited record
// holding a string, an object or a null in one can't break every caller.
const partEntries = (list) => (Array.isArray(list) ? list.filter((used) => used && typeof used === "object") : []);

// A service moves through three stages, and only one of them is "booked
// with a date and the parts in hand":
//   planned   - status "scheduled", not committed: an intention. Its parts
//               stay on the shelf; the inventory just shows them as planned.
//   scheduled - status "scheduled" and `committed`: it has a date, and its
//               parts have come out of the inventory.
//   done      - status "done": its parts were used.
// A service whose parts the shop supplies (`partsFrom: "shop"`) never
// touches the inventory at any stage.
export const isCommitted = (record) => !!record && record.status !== "done" && !!record.committed;
export const partsFromShelf = (record) => !!record && record.partsFrom !== "shop";
export function serviceStage(record) {
  if (!record) return null;
  if (record.status === "done") return "done";
  return record.committed ? "scheduled" : "planned";
}

// What a finished job used from the shelf.
export function consumedBy(record) {
  return record && record.status === "done" && partsFromShelf(record) ? partEntries(record.parts) : [];
}

// What a job not yet done says it will need, wherever the parts come from.
export function neededBy(record) {
  return record && record.status !== "done" ? partEntries(record.partsNeeded) : [];
}

// What a planned job means to take from the shelf -- still on it.
export function plannedFor(record) {
  return record && record.status !== "done" && !record.committed && partsFromShelf(record) ? partEntries(record.partsNeeded) : [];
}

// What a scheduled job has taken out of the inventory.
export function committedFor(record) {
  return isCommitted(record) && partsFromShelf(record) ? partEntries(record.partsNeeded) : [];
}

const sumByPart = (lists) => {
  const totals = new Map();
  for (const used of lists.flat()) {
    if (!used.partId) continue;
    totals.set(used.partId, (totals.get(used.partId) || 0) + (Number(used.quantity) || 0));
  }
  return totals;
};

// How much of each part planned jobs across the garage mean to use. Still on
// the shelf; less this is what's free to plan with. Summed live from the jobs
// themselves, never kept as a counter of its own.
export function setAsideByPart(services) {
  return sumByPart((services || []).map(plannedFor));
}

// How much of each part scheduled jobs have taken out of the inventory --
// already off the shelf count, shown so the count can be explained.
export function committedByPart(services) {
  return sumByPart((services || []).map(committedFor));
}

// What the previous way of counting had already taken off the shelf for
// booked jobs: until now, booking a job took its parts off straight away and
// marked it `reserved`. Only for the one-time move to counting what's
// physically there (see ensurePhysicalStock in app.js).
export function legacyReservedByPart(services) {
  const totals = new Map();
  for (const record of services || []) {
    if (!record || record.status === "done" || !record.reserved) continue;
    for (const used of partEntries(record.partsNeeded)) {
      if (!used.partId) continue;
      totals.set(used.partId, (totals.get(used.partId) || 0) + (Number(used.quantity) || 0));
    }
  }
  return totals;
}

// ---------------------------------------------------------------------------
// The service schedule
//
// A record says what was done. A schedule entry says how often it comes round
// on this vehicle -- every so many miles, every so many months, or both. Put
// the two together and you get the question people actually have: when is this
// next needed?
//
// Intervals belong to the vehicle rather than to the app, because they differ:
// a van towing a trailer wants its oil changed sooner than a commuter car, and
// two vehicles in the same driveway rarely share a service book.
// ---------------------------------------------------------------------------

// One job is "the same job" as another when their names match, ignoring case
// and stray spacing. Exported because the app matches on it too -- deciding
// whether a schedule entry is already on the service list, and which of
// those the visit you just logged covered.
export const normalizeJob = (title) => String(title || "").trim().toLowerCase();

// Every job in a vehicle's history, flattened out of the visits that contain
// them, so a job done as part of a three-item visit still counts as done.
export function completedJobs(services) {
  const jobs = [];
  for (const record of services) {
    if (record.status !== "done") continue;
    for (const item of serviceItems(record)) {
      if (!item.title) continue;
      jobs.push({
        title: item.title,
        servicedOn: record.servicedOn ?? null,
        odometerMiles: record.odometerMiles ?? null,
        record,
      });
    }
  }
  return jobs;
}

// The most recent time a particular job was done. "Most recent" goes by
// odometer where both have one, since that's the reading the next interval is
// measured from; date breaks the tie.
export function lastDoneFor(title, services) {
  const wanted = normalizeJob(title);
  const matches = completedJobs(services).filter((job) => normalizeJob(job.title) === wanted);
  if (!matches.length) return null;

  return matches.sort((a, b) => {
    if (a.odometerMiles !== null && b.odometerMiles !== null && a.odometerMiles !== b.odometerMiles) {
      return a.odometerMiles - b.odometerMiles;
    }
    return String(a.servicedOn || "").localeCompare(String(b.servicedOn || ""));
  })[matches.length - 1];
}

// When each job was last done, by normalized name -- what lastDoneFor would
// say for each, worked out once from the whole history and kept on the
// vehicle's summary, so the garage's look-ahead can read it instead of every
// finished service.
export function lastDoneByJob(services) {
  const byJob = {};
  for (const job of completedJobs(services || [])) {
    const key = normalizeJob(job.title);
    const current = byJob[key];
    const later =
      !current ||
      (job.odometerMiles !== null && current.odometerMiles !== null && job.odometerMiles !== current.odometerMiles
        ? job.odometerMiles > current.odometerMiles
        : String(job.servicedOn || "") >= String(current.servicedOn || ""));
    if (later) byJob[key] = { title: job.title, servicedOn: job.servicedOn, odometerMiles: job.odometerMiles };
  }
  return byJob;
}

// What stands in for a job that has never been logged: the vehicle as it left
// the factory -- zero miles, on January 1st of its model year. Every interval
// then has something to count from, so a job never logged on a 2016 car reads
// as long overdue rather than as a blank the page can say nothing about.
//
// A vehicle with no model year has no such date. Those entries stay
// unmeasurable and say so, rather than counting from a year invented for them.
export function vehicleStartBaseline(vehicleYear) {
  const year = Number(vehicleYear);
  if (!Number.isInteger(year) || year < 1000 || year > 9999) return null;
  return { servicedOn: `${year}-01-01`, odometerMiles: 0 };
}

// When an entry is next needed: the last time it was done plus its interval --
// or, with nothing logged, the same interval measured from the vehicle's own
// beginning.
export function nextDueFor(entry, lastDone, { vehicleYear = null } = {}) {
  const from = lastDone || vehicleStartBaseline(vehicleYear);
  if (!from) return { dueOn: null, dueOdometerMiles: null, neverDone: true, countedFrom: null };
  return {
    dueOn: entry.everyMonths && from.servicedOn ? addMonthsISO(from.servicedOn, entry.everyMonths) : null,
    dueOdometerMiles:
      entry.everyMiles && from.odometerMiles !== null ? from.odometerMiles + entry.everyMiles : null,
    neverDone: !lastDone,
    // Set only when the figures came from the vehicle's age rather than from
    // something logged, so the page can say where they came from -- the
    // difference between a measurement and an assumption is worth showing.
    countedFrom: lastDone ? null : from,
  };
}

// The whole page in one call: each entry with when it was last done, when it's
// next needed, and how urgent that is -- most pressing first.
//
// `lastDone`, when given, is a lastDoneByJob map standing in for the full
// history -- what the garage's look-ahead has, from each vehicle's summary.
export function scheduleRows(
  schedule,
  services,
  { odometerMiles = null, today = new Date(), vehicleYear = null, lastDone: lastDoneMap = null } = {}
) {
  const rows = schedule.map((entry) => {
    const lastDone = lastDoneMap ? lastDoneMap[normalizeJob(entry.title)] || null : lastDoneFor(entry.title, services);
    const due = nextDueFor(entry, lastDone, { vehicleYear });
    // Nothing logged *and* no model year to fall back on is the only case left
    // that can't say when a job is next needed.
    const status =
      due.dueOn === null && due.dueOdometerMiles === null
        ? { key: "unknown", label: "Not logged yet" }
        : serviceStatus({ status: "scheduled", dueOn: due.dueOn, dueOdometerMiles: due.dueOdometerMiles },
            { odometerMiles, today });
    return { ...entry, lastDone, ...due, status };
  });

  const rank = { overdue: 0, soon: 1, unknown: 2, scheduled: 3 };
  return rows.sort((a, b) => {
    if (rank[a.status.key] !== rank[b.status.key]) return rank[a.status.key] - rank[b.status.key];
    return String(a.title || "").localeCompare(String(b.title || ""));
  });
}

// ---------------------------------------------------------------------------
// Every job name in use across the garage
//
// The same job ends up typed a few different ways over the years -- "Oil chg",
// "oil change", "Oil Change" -- each one a distinct string to everything that
// matches on it: the schedule deciding what's already booked, the suggestion
// list, the badge on the garage card. This is the other side of that: one row
// per name (grouped the same case-and-spacing-insensitive way scheduling
// already does), so a rename can fix it everywhere at once.
// ---------------------------------------------------------------------------

// One row per distinct job name across every vehicle's schedule and service
// records: the casing seen most often (that's what a rename starts from), how
// many vehicles carry it, and how many records.
// `serviceNames` is the garage's own list of names -- added ahead of time,
// favorited, or scoped to particular vehicles, the same shelf-wide way parts
// carry a `fitsVehicleIds`. A name saved there shows up here even with
// nothing logged yet; one that's only ever been typed into a record shows up
// too, just without a saved doc behind it (`id: null`) until it's edited.
export function serviceNameReport(vehicles, serviceNames = []) {
  const byKey = new Map();

  const seen = (title, vehicleId) => {
    const raw = String(title || "").trim();
    if (!raw) return;
    const key = normalizeJob(raw);
    const entry = byKey.get(key) || { key, casing: new Map(), vehicleIds: new Set(), records: 0 };
    entry.casing.set(raw, (entry.casing.get(raw) || 0) + 1);
    entry.vehicleIds.add(vehicleId);
    entry.records += 1;
    byKey.set(key, entry);
  };

  for (const vehicle of vehicles) {
    for (const entry of vehicle.schedule || []) seen(entry.title, vehicle.id);
    for (const record of vehicle.services || []) {
      if (record.status === "done") {
        for (const item of serviceItems(record)) seen(item.title, vehicle.id);
      } else {
        seen(record.title, vehicle.id);
      }
    }
  }

  for (const saved of serviceNames) {
    const raw = String(saved.name || "").trim();
    if (!raw) continue;
    const key = normalizeJob(raw);
    if (!byKey.has(key)) byKey.set(key, { key, casing: new Map([[raw, 1]]), vehicleIds: new Set(), records: 0 });
  }

  const savedByKey = new Map(serviceNames.map((saved) => [normalizeJob(saved.name), saved]));

  return [...byKey.values()]
    .map((entry) => {
      const saved = savedByKey.get(entry.key) || null;
      return {
        key: entry.key,
        id: saved?.id || null,
        name: saved?.name || [...entry.casing.entries()].sort((a, b) => b[1] - a[1])[0][0],
        vehicles: entry.vehicleIds.size,
        vehicleIds: [...entry.vehicleIds],
        records: entry.records,
        favorite: !!saved?.favorite,
        fitsVehicleIds: saved?.fitsVehicleIds?.length ? saved.fitsVehicleIds : null,
        defaultParts: saved?.defaultParts?.length ? saved.defaultParts : null,
      };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
}

// Which saved names offer themselves as suggestions on a given vehicle --
// unrestricted names plus any explicitly scoped to it. Favorites bubble to
// the top, since that's what marking one is for; with `favoritesOnly`,
// nothing else is offered at all -- the service schedule's own dropdown,
// where the whole point is to pick from the handful you actually keep on top
// of, not everything that's ever been typed.
export function serviceNameSuggestions(serviceNames, vehicleId, { favoritesOnly = false } = {}) {
  return (serviceNames || [])
    .filter((entry) => !entry.fitsVehicleIds?.length || entry.fitsVehicleIds.includes(vehicleId))
    .filter((entry) => !favoritesOnly || entry.favorite)
    .slice()
    .sort((a, b) => (b.favorite ? 1 : 0) - (a.favorite ? 1 : 0) || String(a.name).localeCompare(String(b.name)))
    .map((entry) => String(entry.name || "").trim())
    .filter(Boolean);
}

// The usual parts for a job, by name -- what a service-names entry's own
// `defaultParts` kit carries, so a title matching one can be pre-filled
// instead of picked from scratch every time. Scoped the same way a
// suggestion is: a kit on a name reserved for other vehicles doesn't apply
// here. Nothing saved yet, or no match at all, both read the same -- null.
export function defaultPartsFor(serviceNames, title, vehicleId = null) {
  const wanted = normalizeJob(title);
  const entry = (serviceNames || []).find(
    (candidate) =>
      normalizeJob(candidate.name) === wanted &&
      (!candidate.fitsVehicleIds?.length || !vehicleId || candidate.fitsVehicleIds.includes(vehicleId))
  );
  return entry?.defaultParts?.length ? entry.defaultParts : null;
}

// ---------------------------------------------------------------------------
// What's coming up
//
// Two kinds of work land on a calendar: jobs actually booked in, and jobs a
// vehicle's schedule implies are next. Both can be due on a date, on an
// odometer reading, or both -- and a mileage on its own says nothing about
// *when*, which is exactly what planning needs. So mileage is turned into a
// date using how fast the vehicle has actually been driven.
// ---------------------------------------------------------------------------

// Miles a day, measured across the whole fill-up history. Needs two readings
// far enough apart to mean anything; a week of records would swing wildly.
const MIN_DAYS_FOR_RATE = 21;

export function milesPerDay(fillups) {
  const sorted = sortFillupsAscending(fillups);
  if (sorted.length < 2) return null;

  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  const miles = last.odometerMiles - first.odometerMiles;
  const start = isoToDate(first.filledOn);
  const end = isoToDate(last.filledOn);
  if (!start || !end || miles <= 0) return null;

  const days = (end - start) / 86400000;
  if (days < MIN_DAYS_FOR_RATE) return null;
  return miles / days;
}

const pad = (n) => String(n).padStart(2, "0");

export function dateAfterDays(days, today = new Date()) {
  const date = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  date.setDate(date.getDate() + Math.round(days));
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

// What's asking for attention across the whole garage: everything overdue and
// everything due soon, each group soonest-first. Nothing further out -- the
// point of this list is what you'd otherwise forget, not the whole year.
export function upcomingWork(vehicles, { today = new Date() } = {}) {
  const overdue = [];
  const soon = [];
  const later = [];

  for (const vehicle of vehicles) {
    const services = vehicle.services || [];
    const odometerMiles = vehicle.odometerMiles ?? null;
    // A vehicle loaded from its summary carries these worked out already; one
    // loaded with its whole history works them out here.
    const rate = vehicle.milesPerDay !== undefined ? vehicle.milesPerDay : milesPerDay(vehicle.fillups || []);

    const rows = [];

    // Booked jobs first; they're a commitment rather than a rule.
    for (const service of services) {
      if (service.status === "done") continue;
      rows.push({
        source: "booked",
        id: service.id,
        committed: !!service.committed,
        title: service.title,
        dueOn: service.dueOn || null,
        dueOdometerMiles: service.dueOdometerMiles ?? null,
      });
    }

    // Then anything the schedule says is next, unless it's already booked --
    // including jobs never logged, which the schedule dates from the vehicle's
    // own beginning. Those dates are assumptions rather than measurements, so
    // the row carries `neverDone` and says as much.
    const booked = new Set(rows.map((row) => normalizeJob(row.title)));
    for (const entry of scheduleRows(vehicle.schedule || [], services, {
      odometerMiles,
      today,
      vehicleYear: vehicle.year ?? null,
      lastDone: vehicle.lastDoneByJob || null,
    })) {
      if (booked.has(normalizeJob(entry.title))) continue;
      rows.push({
        source: "schedule",
        id: entry.id,
        title: entry.title,
        dueOn: entry.dueOn || null,
        dueOdometerMiles: entry.dueOdometerMiles ?? null,
        neverDone: entry.neverDone,
        countedFrom: entry.countedFrom || null,
      });
    }

    for (const row of rows) {
      const milesAway =
        row.dueOdometerMiles !== null && odometerMiles !== null ? row.dueOdometerMiles - odometerMiles : null;
      // Only miles still to drive can be turned into a date. Projecting from a
      // mileage already passed used to clamp to today, which read as "due
      // today" on a job thirty thousand miles past -- so it gets no date at
      // all, and the row says how far past it is instead.
      const projectedOn = milesAway !== null && milesAway > 0 && rate ? dateAfterDays(milesAway / rate, today) : null;

      // Whichever comes first, as everywhere else in the app.
      const on = row.dueOn && projectedOn ? (row.dueOn < projectedOn ? row.dueOn : projectedOn) : row.dueOn || projectedOn;

      const entry = {
        ...row,
        vehicleId: vehicle.id,
        vehicleName: vehicle.name,
        milesAway,
        on,
        projected: !!on && on === projectedOn && !(row.dueOn && row.dueOn <= projectedOn),
      };

      // Overdue by the same rule as everywhere else, rather than by whether
      // `on` fell in the past. A job driven past its due mileage projects to
      // *today* -- the projection can't run backwards -- so going by the date
      // alone would file something 38,000 miles overdue under this month.
      const status = serviceStatus(
        { status: "scheduled", dueOn: row.dueOn, dueOdometerMiles: row.dueOdometerMiles },
        { odometerMiles, today }
      );

      // A mileage still further off than that, but one this vehicle will reach
      // within the month at its usual pace, is just as soon.
      if (row.source === "schedule" && status.key === "scheduled" && projectedOn && daysUntil(projectedOn, today) <= SOON_DAYS) {
        Object.assign(status, { key: "soon", label: "Due soon" });
      }
      entry.status = status;

      // Work comfortably ahead is kept apart, so a screen can leave it out or
      // fold it away: listed with the rest it buries the two jobs you actually
      // have to deal with.
      if (status.key === "overdue") overdue.push(entry);
      else if (status.key === "soon") soon.push(entry);
      else if (row.source === "schedule") later.push(entry);
    }
  }

  // A job with no date to sort by goes last in its group rather than first,
  // which is what an empty string would do.
  const soonestFirst = (a, b) =>
    String(a.on || "9999").localeCompare(String(b.on || "9999")) ||
    String(a.vehicleName).localeCompare(String(b.vehicleName));
  // Oldest first among the overdue, which is longest-overdue first.
  overdue.sort(soonestFirst);
  soon.sort(soonestFirst);
  later.sort(soonestFirst);
  return { overdue, soon, later };
}


// ---------------------------------------------------------------------------
// Needs attention
//
// Everything worth doing next, as plain data the garage screen draws. What it
// needs from a vehicle's whole history is worked out by historySummary() and
// kept on the vehicle, so a garage visit doesn't read that history.
// ---------------------------------------------------------------------------

const daysBetween = (from, to) => Math.round((isoToDate(to) - isoToDate(from)) / 86400000);

export function historySummary(services, fillups) {
  const byJob = new Map();
  for (const job of completedJobs(services || [])) {
    const key = normalizeJob(job.title);
    if (!byJob.has(key)) byJob.set(key, { title: job.title, visits: new Map() });
    // One visit counts once, however many lines name the job.
    byJob.get(key).visits.set(job.record, job);
  }

  const usualShops = {};
  const frequentJobs = [];
  for (const [key, { title, visits }] of byJob) {
    const jobs = [...visits.values()].filter((job) => job.servicedOn).sort((a, b) => a.servicedOn.localeCompare(b.servicedOn));

    // Somewhere other than home for most of the last three times.
    const last = jobs.slice(-3).reverse();
    const away = last.filter((job) => job.record.shop && !/^home$/i.test(String(job.record.shop).trim()));
    if (away.length * 2 > last.length) usualShops[key] = String(away[0].record.shop).trim();

    if (jobs.length < 3) continue;
    const miles = [];
    const days = [];
    for (let i = 1; i < jobs.length; i++) {
      const [a, b] = [jobs[i - 1], jobs[i]];
      if (a.odometerMiles != null && b.odometerMiles > a.odometerMiles) miles.push(b.odometerMiles - a.odometerMiles);
      const gap = daysBetween(a.servicedOn, b.servicedOn);
      if (gap > 0) days.push(gap);
    }
    const everyMiles = miles.length ? median(miles) : null;
    const everyDays = days.length ? median(days) : null;
    if (everyMiles === null && everyDays === null) continue;
    frequentJobs.push({
      title,
      count: jobs.length,
      everyMiles: everyMiles === null ? null : Math.max(500, Math.round(everyMiles / 500) * 500),
      everyMonths: everyDays === null ? null : Math.max(1, Math.round(everyDays / 30.4)),
    });
  }
  frequentJobs.sort((a, b) => b.count - a.count || a.title.localeCompare(b.title));

  const dates = (fillups || []).map((f) => f.filledOn).filter(Boolean).sort();
  const gaps = dates.slice(1).map((on, i) => daysBetween(dates[i], on)).slice(-10);

  return {
    usualShops,
    frequentJobs: frequentJobs.slice(0, 20),
    mpgDrop: mpgDrop(fillups || []),
    usualFillGapDays: dates.length >= 5 ? Math.round(median(gaps)) : null,
    lastFilledOn: dates[dates.length - 1] || null,
  };
}

// The last three tanks against the twenty before them, if they're down by 15%
// or more. Readings already set aside as outliers don't count here either.
function mpgDrop(fillups) {
  const tanks = computeFuelStats(fillups).entries.filter((e) => e.segment && e.counted);
  if (tanks.length < 8) return null;
  const rate = (list) => list.reduce((sum, e) => sum + e.segment.miles, 0) / list.reduce((sum, e) => sum + e.segment.gallons, 0);
  const now = rate(tanks.slice(-3));
  const usual = rate(tanks.slice(-23, -3));
  return now <= usual * 0.85 ? { now, usual, percent: Math.round((1 - now / usual) * 100) } : null;
}

const COMMON_WORDS = new Set(["replace", "check", "change", "inspect", "added", "add", "the", "and", "for", "into", "top", "new", "system"]);
const wordsOf = (text) => String(text || "").toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2 && !COMMON_WORDS.has(w));
export const isOilChange = (title) => /\boil\b/i.test(title) && !/filter|seafoam|transmission|check/i.test(title);
const isCheckOnly = (title) => /^\s*(check|inspect)/i.test(title);
const fitsOnly = (part, vehicleId) => (part.fitsVehicleIds || []).includes(vehicleId);

// What a job takes from the shelf on a vehicle: the schedule entry's own
// parts, else the job name's saved kit, else the parts that name this vehicle
// and are called what the job is ("Replace engine air filter"). The last is a
// guess -- good enough to say what's on the shelf, never to book.
export function partsForJob(vehicle, entry, { vehicles = [vehicle], parts = [], serviceNames = [] } = {}) {
  const listed = entry.partsNeeded?.length ? entry.partsNeeded : defaultPartsFor(serviceNames, entry.title, vehicle.id);
  if (listed) {
    return listed
      .map((used) => ({ part: parts.find((p) => p.id === used.partId), need: Number(used.quantity) || 0, listed: true }))
      .filter((row) => row.part);
  }
  if (isCheckOnly(entry.title)) return [];
  const vocabulary = new Set(["motor", ...vehicles.flatMap((v) => (v.schedule || []).flatMap((e) => wordsOf(e.title)))]);
  const jobWords = new Set(wordsOf(entry.title));
  if (isOilChange(entry.title)) for (const word of ["oil", "motor", "filter"]) jobWords.add(word);
  return parts
    .filter((part) => {
      if (partKind(part) === "tool" || !fitsOnly(part, vehicle.id)) return false;
      const all = wordsOf(part.name);
      const known = all.filter((w) => vocabulary.has(w));
      return known.length > 0 && known.every((w) => jobWords.has(w)) && all.filter((w) => jobWords.has(w)).length * 2 >= all.length;
    })
    .map((part) => ({ part, need: 0, listed: false }));
}

// Jobs done often on a vehicle that its schedule doesn't have.
export function jobsToSchedule(vehicle) {
  const have = new Set((vehicle.schedule || []).map((entry) => normalizeJob(entry.title)));
  return (vehicle.frequentJobs || []).filter((job) => !have.has(normalizeJob(job.title)));
}

// Items in three groups: 0 now, 1 coming up, 2 when you get a chance. `key`
// is there on whatever can be put off; `vehicle.snoozed` and a part's
// `shopSnoozedUntil` say until when.
export function attentionItems({ vehicles, parts = [], serviceNames = [], setAside = null, today = new Date() }) {
  const items = [];
  const now = dateAfterDays(0, today);
  const week = dateAfterDays(7, today);
  const { overdue, soon } = upcomingWork(vehicles, { today });
  const due = [...overdue, ...soon].filter((row) => row.source === "schedule" && !row.neverDone);

  for (const vehicle of vehicles) {
    const add = (item) => {
      if (item.key && (vehicle.snoozed?.[item.key] || "") > now) return;
      items.push({ vehicleId: vehicle.id, vehicleName: vehicle.name, ...item });
    };
    const shopFor = (title) => vehicle.usualShops?.[normalizeJob(title)] || null;
    const open = (vehicle.services || []).filter((service) => service.status !== "done");

    for (const service of open) {
      if (isCommitted(service)) {
        if (service.dueOn && service.dueOn < now) add({ type: "past", group: 0, rank: 0, service });
        else add({ type: "booked", group: service.dueOn && service.dueOn <= week ? 0 : 2, rank: 1, service });
        continue;
      }
      const need = sumByPart([plannedFor(service)]);
      const short = [...need]
        .map(([id, quantity]) => ({ part: parts.find((p) => p.id === id), quantity }))
        .filter(({ part, quantity }) => part && partKind(part) !== "tool" && quantity > (Number(part.quantity) || 0) + 1e-9)
        .map(({ part, quantity }) => ({ part, short: quantity - (Number(part.quantity) || 0) }));
      // A plan already due, or due this week, isn't one for "when you get a
      // chance", whether or not its parts are in.
      const status = serviceStatus(service, { odometerMiles: vehicle.odometerMiles ?? null, today }).key;
      const group = status === "overdue" || (service.dueOn && service.dueOn <= week) ? 0 : short.length || status === "soon" ? 1 : 2;
      add(short.length ? { type: "short", group, rank: 2, status, service, short } : { type: "ready", group, rank: 3, status, service });
    }

    for (const row of due.filter((candidate) => candidate.vehicleId === vehicle.id)) {
      const entry = (vehicle.schedule || []).find((candidate) => candidate.id === row.id) || row;
      const shop = shopFor(row.title);
      const jobParts = shop ? [] : partsForJob(vehicle, entry, { vehicles, parts, serviceNames });
      const late = row.status.key === "overdue";
      add({
        type: "due",
        key: `due:${normalizeJob(row.title)}`,
        group: late ? 0 : 1,
        rank: late ? 0 : 2,
        overdue: late,
        row,
        shop,
        parts: jobParts,
        noFilter: !shop && isOilChange(row.title) && !jobParts.some(({ part }) => /filter/i.test(part.name)),
      });
    }

    if (vehicle.mpgDrop) add({ type: "mpg", key: "mpg", group: 1, rank: 5, ...vehicle.mpgDrop });
    if (vehicle.lastFilledOn && vehicle.usualFillGapDays != null) {
      const usual = vehicle.usualFillGapDays;
      const since = daysBetween(vehicle.lastFilledOn, now);
      if (since > Math.max(usual * 2, usual + 7)) add({ type: "gas", key: "gas", group: 1, rank: 6, since, usual });
    }

    const extra = jobsToSchedule(vehicle);
    if (extra.length) add({ type: "unscheduled", key: "unscheduled", group: 2, rank: 7, jobs: extra });

    const oil = (vehicle.schedule || []).find((entry) => isOilChange(entry.title));
    if (oil && !shopFor(oil.title)) {
      const known = partsForJob(vehicle, oil, { vehicles, parts, serviceNames }).map(({ part }) => part);
      for (const [kind, test] of [
        ["oil filter", /oil filter/i],
        ["motor oil", /motor oil|\d+w-?\d+/i],
      ]) {
        if (known.some((part) => test.test(part.name)) || parts.some((part) => test.test(part.name) && fitsOnly(part, vehicle.id))) continue;
        add({ type: "missing", key: `missing:${kind}`, group: 2, rank: 8, kind });
      }
    }

    const booked = new Set(open.map((service) => normalizeJob(service.title)));
    const never = (vehicle.schedule || []).filter((entry) => {
      const key = normalizeJob(entry.title);
      const done = vehicle.lastDoneByJob ? vehicle.lastDoneByJob[key] : lastDoneFor(entry.title, vehicle.services || []);
      return !done && !booked.has(key);
    });
    if (never.length) add({ type: "never", key: "never", group: 2, rank: 9, titles: never.map((entry) => entry.title) });
  }

  const byStore = new Map();
  for (const need of shelfShortages(parts.filter((part) => !((part.shopSnoozedUntil || "") > now)), setAside)) {
    const store = need.vendor || "";
    if (!byStore.has(store)) byStore.set(store, []);
    byStore.get(store).push(need);
  }
  for (const [store, needs] of byStore) items.push({ type: "shop", key: `shop:${store}`, group: 1, rank: 4, store, needs });

  return items.sort((a, b) => a.group - b.group || a.rank - b.rank);
}

// ---------------------------------------------------------------------------
// Which job a part went on, for visits saved before that was recorded
//
// A visit covering several jobs records, per part, which job it went on
// (`forJob`). Visits saved before that -- or with nobody picking -- don't,
// and there's no getting the answer back for certain. This fills it in only
// where the evidence points at exactly one of the visit's jobs:
//   - `usualParts(vehicleId, job)`: the part ids a job usually takes on that
//     vehicle (its schedule entry's parts, or the job name's saved kit)
//   - every finished visit where the answer isn't in doubt: a single-job
//     record, or a part that already says its job -- on the same vehicle
//     first, then anywhere in the garage
// A part none of the jobs claims, or more than one does, is left as it is
// and reported, for someone to pick by hand.
// ---------------------------------------------------------------------------

export function inferPartJobs(records, usualParts = () => []) {
  const jobsOf = (record) => serviceItems(record).map((item) => item.title).filter(Boolean);

  // What history says: part ids seen on each job, by vehicle and garage-wide.
  const seenOnVehicle = new Map();
  const seenAnywhere = new Map();
  const note = (vehicleId, job, partId) => {
    const key = normalizeJob(job);
    for (const [map, k] of [
      [seenOnVehicle, `${vehicleId}|${key}`],
      [seenAnywhere, key],
    ]) {
      if (!map.has(k)) map.set(k, new Set());
      map.get(k).add(partId);
    }
  };
  // A scheduled job's parts only count when they name their job: until
  // recently, booking several jobs at once put every part on the first one.
  for (const record of records) {
    const jobs = jobsOf(record);
    const used = record.status === "done" ? asArray(record.parts) : asArray(record.partsNeeded).filter((p) => p && p.forJob);
    for (const part of used) {
      if (!part || !part.partId) continue;
      const job = part.forJob || (jobs.length === 1 ? jobs[0] : null);
      if (job) note(record.vehicleId, job, part.partId);
    }
  }

  // The jobs on a visit that claim a part, strongest evidence first: the
  // vehicle's own kits and history settle it if they can, the garage's
  // history only if they can't.
  const claimants = (record, jobs, partId) => {
    const tiers = [
      (job) =>
        asArray(usualParts(record.vehicleId, job)).includes(partId) ||
        !!seenOnVehicle.get(`${record.vehicleId}|${normalizeJob(job)}`)?.has(partId),
      (job) => !!seenAnywhere.get(normalizeJob(job))?.has(partId),
    ];
    for (const claims of tiers) {
      const found = jobs.filter(claims);
      if (found.length) return found;
    }
    return [];
  };

  const fixes = [];
  const unclear = [];
  for (const record of records) {
    if (record.status !== "done") continue;
    const jobs = jobsOf(record);
    const parts = asArray(record.parts);
    if (jobs.length < 2 || !parts.some((used) => used && used.partId && !used.forJob)) continue;

    let filled = 0;
    const stillOpen = [];
    const updated = parts.map((used) => {
      if (!used || !used.partId || used.forJob) return used;
      const found = claimants(record, jobs, used.partId);
      if (found.length === 1) {
        filled += 1;
        return { ...used, forJob: found[0] };
      }
      stillOpen.push(used.name || "Part");
      return used;
    });
    if (filled) fixes.push({ vehicleId: record.vehicleId, id: record.id, parts: updated, filled });
    if (stillOpen.length) {
      unclear.push({ vehicleId: record.vehicleId, id: record.id, title: record.title, servicedOn: record.servicedOn, parts: stillOpen });
    }
  }
  return { fixes, unclear };
}

const asArray = (value) => (Array.isArray(value) ? value : []);

// ---------------------------------------------------------------------------
// Second looks
//
// Slips that quietly spoil the figures worked out from them, caught as
// they're typed: a mileage that can't belong to its date (most often today's,
// left on a visit from a year ago), and a total with its decimal point gone.
// Each returns what's odd, to ask about, never to refuse.
// ---------------------------------------------------------------------------

const MILEAGE_SLACK = 50;

// The fill-ups either side of a date, and whether a mileage falls outside
// them. Null when it fits, or there's nothing to judge by.
export function mileageDoubt(on, miles, fillups) {
  if (!on || miles === null || !Number.isFinite(miles)) return null;
  const read = (fillups || []).filter((f) => f.filledOn && Number.isFinite(f.odometerMiles));
  const before = read.filter((f) => f.filledOn < on).map((f) => f.odometerMiles);
  const after = read.filter((f) => f.filledOn > on).map((f) => f.odometerMiles);
  const low = before.length ? Math.max(...before) : null;
  const high = after.length ? Math.min(...after) : null;
  if (low !== null && high !== null && low > high) return null; // the record itself disagrees
  const fits = (low === null || miles >= low - MILEAGE_SLACK) && (high === null || miles <= high + MILEAGE_SLACK);
  return fits ? null : { low, high };
}

export function priceDoubt(gallons, totalCents) {
  if (!(gallons > 0) || !(totalCents > 0)) return null;
  const perGallonCents = totalCents / gallons;
  return perGallonCents < 50 || perGallonCents > 1200 ? perGallonCents : null;
}

// ---------------------------------------------------------------------------
// Does a part's history add up to its count?
// ---------------------------------------------------------------------------

// How much of each a gallon holds, for a job recorded in another measure than
// the part is counted in now.
const PER_GALLON = { gal: 1, qt: 4, pt: 8, cup: 16, oz: 128, l: 3.785411784, ml: 3785.411784 };

function inUnitOf(quantity, from, to) {
  const n = Number(quantity) || 0;
  const [a, b] = [from, to].map((unit) => PER_GALLON[String(unit || "").toLowerCase()]);
  return a && b && a !== b ? (n / a) * b : n;
}

const isBought = (entry) => !entry.kind || entry.kind === "bought";
const toCents = (n) => Math.round(n * 100) / 100;

// Everything that has moved one part's count, oldest first, each with what
// it left behind. `entries` is the stock log and `services` every service in
// the garage ({ id, vehicleId, ... }).
//
// What jobs took comes from the service records themselves, not the log's
// "job" entries: those started later, and a deleted job's cancel out. The
// exception is a vehicle since removed, whose records went with it.
//
// `gap` is how far the count is above (or below) what the history comes to.
// `noStart` says the likely reason is only that nobody recorded what was
// already there; anything else means a missing or wrong entry.
export function partLedger(part, entries, services, vehicleIds = null) {
  const rows = [];
  for (const entry of entries || []) {
    if (!entry || entry.partId !== part.id) continue;
    if (entry.kind === "job" && !(entry.vehicleId && vehicleIds && !vehicleIds.has(entry.vehicleId))) continue;
    const change = entry.change != null ? Number(entry.change) || 0 : isBought(entry) ? Number(entry.quantity) || 0 : 0;
    rows.push({ on: entry.purchasedOn || null, change, entry });
  }
  for (const service of services || []) {
    for (const used of [...consumedBy(service), ...committedFor(service)]) {
      if (used.partId !== part.id) continue;
      rows.push({ on: service.servicedOn || service.dueOn || null, change: -inUnitOf(used.quantity, used.unit, part.unit), service, used });
    }
  }
  // On one day, what came in before what went out; a recount says how the
  // day ended, so it's last.
  const rank = (row) => (row.entry?.kind === "start" ? 0 : row.entry?.kind === "recount" ? 3 : row.change > 0 ? 1 : 2);
  rows.sort((a, b) => String(a.on || "").localeCompare(String(b.on || "")) || rank(a) - rank(b));
  let total = 0;
  for (const row of rows) {
    total += row.change;
    row.leaves = toCents(total);
  }
  total = toCents(total);
  const count = toCents(Number(part.quantity) || 0);
  const gap = partKind(part) === "tool" ? 0 : toCents(count - total);
  const anchored = rows.some((row) => row.entry && (row.entry.kind === "start" || row.entry.kind === "recount"));
  return { rows, total, count, gap, noStart: gap > 0 && !anchored };
}
