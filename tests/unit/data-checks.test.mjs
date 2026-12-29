// check-data has to find what's planted, and say nothing about a clean garage.
import { dataProblems } from "../../tools/data-checks.mjs";
import { check, report } from "../helpers/serve.mjs";

const fill = (id, filledOn, odometerMiles, totalCents = 3000) => ({ id, filledOn, odometerMiles, gallons: 10, totalCents, fullTank: true });
const garage = () => ({
  vehicles: [{
    name: "Van", startOdometerMiles: 900, odometerMiles: 1600, avgMpg: 30,
    lastDoneByJob: { "oil change": { servicedOn: "2026-01-10", odometerMiles: 1350 } },
    fillups: [fill("a", "2026-01-01", 1000), fill("b", "2026-01-08", 1300), fill("c", "2026-01-15", 1600)],
    services: [{ title: "Oil change", status: "done", servicedOn: "2026-01-10", odometerMiles: 1350, items: [{ title: "Oil change" }] }],
    schedule: [{ title: "Oil change", everyMiles: 5000 }],
  }],
  parts: [{ id: "p1", name: "Oil", quantity: 2 }],
  serviceNames: [{ name: "Oil change" }],
});
const clean = dataProblems(garage());
check("a clean garage has nothing to say", clean.length === 0);
if (clean.length) console.log(clean);

const finds = (label, pattern, spoil) => {
  const data = garage();
  spoil(data, data.vehicles[0]);
  check(`finds ${label}`, dataProblems(data).some((line) => pattern.test(line)));
};
finds("a price with its decimal point lost", /\$3000\.00/, (d, v) => { v.fillups[2].totalCents = 300000; });
finds("a fill-up with no cost", /no cost/, (d, v) => { v.fillups[1].totalCents = 0; });
finds("a mileage that isn't from that date", /at 9000 mi/, (d, v) => { v.services[0].odometerMiles = 9000; });
finds("a visit logged twice", /logged twice/, (d, v) => { v.services.push({ ...v.services[0], servicedOn: "2026-01-12" }); });
finds("an MPG out of step", /MPG/, (d, v) => { v.avgMpg = 25; });
finds("last-done dates out of step", /last-done/, (d, v) => { v.lastDoneByJob = {}; });
finds("a job scheduled twice", /schedule twice/, (d, v) => { v.schedule.push({ ...v.schedule[0] }); });
finds("a part that's gone", /gone/, (d, v) => { v.schedule[0].partsNeeded = [{ partId: "old", name: "Filter" }]; });
finds("a service name saved twice", /2 times/, (d) => { d.serviceNames.push({ name: "oil change " }); });

report();
