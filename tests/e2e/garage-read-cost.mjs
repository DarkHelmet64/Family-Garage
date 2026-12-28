// The garage screen's look-ahead (Coming Up) reads as little as it can.
//
// First visit with summaries older than this app: everything is read, as
// one collection-group query per collection (not one per vehicle), and each
// vehicle's summary is refreshed. Every visit after: the summaries already
// say each vehicle's odometer, miles a day and when each job was last done,
// so only the jobs still booked and the schedules are read -- no fill-ups
// and no finished services at all -- and Coming Up says exactly the same.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");

const app = await launchApp(FIXTURE);
const { page, base } = app;
const comingUp = () => page.textContent("#coming-up-body");

// 1. Stale summaries: the full read, grouped.
await page.goto(base, { waitUntil: "networkidle" });
await page.waitForSelector(".vehicle-row");
await page.waitForTimeout(600);
let reads = await page.evaluate(() => window.__reads.getDocs);
check("services read as exactly one collection-group query for both vehicles, not one each", reads["collectionGroup:services"] === 1);
check("schedule read as exactly one collection-group query for both vehicles, not one each", reads["collectionGroup:schedule"] === 1);
check("fill-ups read as exactly one collection-group query for both vehicles, not one each", reads["collectionGroup:fillups"] === 1);
const firstComingUp = await comingUp();
check("Needs attention has the overdue oil change, the plans and what's never logged", /Oil change/.test(firstComingUp) && /Overdue/.test(firstComingUp) && /Brake pads/.test(firstComingUp) && /When you get a chance/.test(firstComingUp));
const summaries = await page.evaluate(() =>
  window.__db.vehicles.map((v) => ({ version: v.statsVersion, hasRate: "milesPerDay" in v, jobs: v.lastDoneByJob, lastFill: v.lastFilledOn }))
);
check(
  "each vehicle's summary is refreshed with miles a day, when each job was last done, and the last fill-up",
  summaries.every((s) => s.version === 5 && s.hasRate && s.jobs && typeof s.jobs === "object" && /^\d{4}-\d{2}-\d{2}$/.test(s.lastFill || ""))
);

// 2. Current summaries: only what's still booked, and the schedules.
await page.reload({ waitUntil: "networkidle" });
await page.waitForSelector(".vehicle-row");
await page.waitForTimeout(600);
reads = await page.evaluate(() => window.__reads.getDocs);
check("with current summaries, only booked jobs are read", reads["collectionGroup:services?status==scheduled"] === 1 && !reads["collectionGroup:services"]);
check("…and no fill-ups at all", !Object.keys(reads).some((k) => /fillups/.test(k)));
check("…and nothing read per vehicle", !Object.keys(reads).some((k) => /^vehicles\/.+\/(services|schedule|fillups)$/.test(k)));
check("Coming Up says exactly the same from the summaries", (await comingUp()) === firstComingUp);
check("…with Blue Odyssey's rows still there", (await page.locator('.att-item:has-text("Blue Odyssey")').count()) > 0);

report(app.errors);
await app.close();
