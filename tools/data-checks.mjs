// What check-data.mjs looks for, kept apart from the reading so it can be tested.
import { computeFuelStats, serviceItems, normalizeJob, lastDoneByJob, mileageDoubt, priceDoubt, looksDerived } from "../stats.js";

const asList = (value) => (Array.isArray(value) ? value : []);
const same = (a, b) => (a ?? null) === (b ?? null) || Math.abs(a - b) < 0.0001;

export function dataProblems({ vehicles, parts, serviceNames }) {
  const problems = [];
  const partIds = new Set(parts.map((part) => part.id));

  for (const vehicle of vehicles) {
    const { fillups, services, schedule } = vehicle;
    const say = (text) => problems.push(`${vehicle.name}: ${text}`);

    const { summary } = computeFuelStats(fillups);
    const readings = [vehicle.startOdometerMiles, ...fillups.map((f) => f.odometerMiles), ...services.map((s) => s.odometerMiles)];
    const odometer = Math.max(...readings.filter(Number.isFinite));
    if (Number.isFinite(odometer) && !same(vehicle.odometerMiles, odometer)) say(`shows ${vehicle.odometerMiles} mi, but its records reach ${odometer}`);
    if (!same(vehicle.avgMpg, summary.avgMpg)) say(`shows ${vehicle.avgMpg} MPG, but its fill-ups make ${summary.avgMpg}`);
    const jobs = (map) => JSON.stringify(Object.entries(map || {}).map(([job, done]) => [job, done?.servicedOn ?? null, done?.odometerMiles ?? null]).sort());
    if (jobs(vehicle.lastDoneByJob) !== jobs(lastDoneByJob(services))) say("its last-done dates are out of step with its services");

    const seen = new Set();
    for (const fill of fillups) {
      const key = `${fill.filledOn}|${fill.odometerMiles}`;
      if (seen.has(key)) say(`two fill-ups on ${fill.filledOn} at ${fill.odometerMiles} mi`);
      seen.add(key);
      if (!(fill.totalCents > 0)) say(`the ${fill.filledOn} fill-up has no cost`);
      const price = priceDoubt(fill.gallons, fill.totalCents);
      if (price) say(`the ${fill.filledOn} fill-up cost $${(fill.totalCents / 100).toFixed(2)}, $${(price / 100).toFixed(2)} a gallon`);
      const doubt = mileageDoubt(fill.filledOn, fill.odometerMiles, fillups.filter((other) => other !== fill));
      if (doubt) say(`the ${fill.filledOn} fill-up is at ${fill.odometerMiles} mi, among ones from ${doubt.low} to ${doubt.high}`);
    }

    // The same job at the same mileage twice is one visit entered twice.
    const visits = new Map();
    for (const service of services) {
      const items = serviceItems(service).map((item) => normalizeJob(item.title));
      const when = service.servicedOn || service.dueOn || "no date";
      if (!items.length) say(`a service (${when}) lists no jobs`);
      if (looksDerived(service.title)) say(`"${service.title}" (${when}) is still named by count`);
      if (service.status === "done") {
        if (!service.servicedOn) say(`"${service.title}" is done but has no date`);
        const doubt = mileageDoubt(service.servicedOn, service.odometerMiles, fillups);
        if (doubt) say(`"${service.title}" on ${service.servicedOn} is at ${service.odometerMiles} mi, among fill-ups from ${doubt.low} to ${doubt.high}`);
        for (const item of new Set(service.odometerMiles == null ? [] : items)) {
          const key = `${item}|${service.odometerMiles}`;
          if (visits.has(key)) {
            say(`"${item}" is logged twice at ${service.odometerMiles} mi: ${[visits.get(key), service.servicedOn].sort().join(" and ")}`);
          }
          visits.set(key, service.servicedOn);
        }
      } else {
        for (const need of asList(service.partsNeeded)) if (need.partId && !partIds.has(need.partId)) say(`"${service.title}" needs a part that's gone: ${need.name}`);
      }
    }

    const planned = new Set();
    for (const entry of schedule) {
      const job = normalizeJob(entry.title);
      if (planned.has(job)) say(`"${entry.title}" is on its schedule twice`);
      planned.add(job);
      if (!entry.everyMiles && !entry.everyMonths) say(`"${entry.title}" is on its schedule with no interval`);
      for (const need of asList(entry.partsNeeded)) if (need.partId && !partIds.has(need.partId)) say(`"${entry.title}" on its schedule needs a part that's gone: ${need.name}`);
    }
  }

  for (const part of parts) if (part.quantity < 0) problems.push(`${part.name}: counted below zero (${part.quantity})`);
  const names = new Map();
  for (const { name } of serviceNames) names.set(normalizeJob(name), (names.get(normalizeJob(name)) || 0) + 1);
  for (const [name, count] of names) if (count > 1) problems.push(`the service name "${name}" is saved ${count} times`);
  return problems;
}
