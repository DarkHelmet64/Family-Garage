// The fuel figures, against answers worked out by hand -- not by the code
// under test -- and the second looks that keep bad records out of them.
import { computeFuelStats, mileageDoubt, priceDoubt } from "../../stats.js";
import { check, report } from "../helpers/serve.mjs";

const fill = (id, filledOn, odometerMiles, gallons, totalCents, fullTank = true) => ({ id, filledOn, odometerMiles, gallons, totalCents, fullTank });
const near = (a, b) => a !== null && Math.abs(a - b) < 0.0001;

// 300 miles on 10 gal = 30; then 100 + 200 miles on 5 (partial) + 7.5 = 24.
const basic = computeFuelStats([
  fill("d", "2026-01-22", 10600, 7.5, 3000),
  fill("a", "2026-01-01", 10000, 12, 3600),
  fill("c", "2026-01-15", 10400, 5, 1500, false),
  fill("b", "2026-01-08", 10300, 10, 3000),
]);
const mpgOf = Object.fromEntries(basic.entries.map((entry) => [entry.id, entry.mpg]));
check("the first fill-up has no MPG to give", mpgOf.a === null);
check("miles since the last full tank, over the gallons put in", near(mpgOf.b, 30));
check("a partial fill gives no MPG of its own", mpgOf.c === null);
check("its gallons count at the next full tank", near(mpgOf.d, 24));
check("the average is all the miles over all the gallons: 600 / 22.5", near(basic.summary.avgMpg, 600 / 22.5));
check("last, best and worst", near(basic.summary.lastMpg, 24) && near(basic.summary.bestMpg, 30) && near(basic.summary.worstMpg, 24));
check("cost per mile leaves out the first tank: $75.00 / 600 mi", near(basic.summary.costPerMileCents, 12.5));
check("average price: $111.00 / 34.5 gal", near(basic.summary.avgPriceCents, 11100 / 34.5));
check("total spent counts every fill-up", basic.summary.totalCostCents === 11100);

// The third was saved without its cost.
const unpriced = computeFuelStats([
  fill("a", "2026-01-01", 1000, 10, 3000),
  fill("b", "2026-01-08", 1300, 10, 3000),
  fill("c", "2026-01-15", 1600, 10, 0),
  fill("d", "2026-01-22", 1900, 10, 3000),
]).summary;
check("a fill-up with no cost isn't free fuel: still $3.00 a gallon", near(unpriced.avgPriceCents, 300));
check("nor free miles: still 10¢ a mile", near(unpriced.costPerMileCents, 10));
check("its miles and gallons still count toward MPG", near(unpriced.avgMpg, 30));

const around = [fill("a", "2025-01-23", 62444, 13, 1), fill("b", "2025-01-27", 62724, 14, 1), fill("c", "2026-09-01", 86759, 15, 1)];
check("a mileage between the fill-ups either side fits", mileageDoubt("2025-01-24", 62500, around) === null);
const doubt = mileageDoubt("2025-01-24", 86759, around);
check("today's mileage on an old visit is questioned", doubt?.low === 62444 && doubt?.high === 62724);
check("after the last fill-up, anything higher fits", mileageDoubt("2026-10-01", 90000, around) === null);
check("and lower is questioned", mileageDoubt("2026-10-01", 80000, around) !== null);
check("nothing to judge by, nothing to question", mileageDoubt("2026-10-01", 5, []) === null);
check("$8,385.00 for 21 gallons is questioned", priceDoubt(20.967, 838500) !== null);
check("$83.85 isn't", priceDoubt(20.967, 8385) === null);
check("nor is 91¢ a gallon, as in spring 2020", priceDoubt(15.042, 1367) === null);
check("nor a fill-up without its cost", priceDoubt(15, 0) === null);

report();
