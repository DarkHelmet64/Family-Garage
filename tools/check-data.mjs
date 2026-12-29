// Reads the real garage and lists records that look wrong. It never writes:
//
//   npm run check-data
//
// Once the database is locked it needs FIREBASE_SERVICE_ACCOUNT set to a
// service account key (see notify/access.js).
//
// The app's own tests run on made-up records, so they can't notice a slip in
// the real ones. This can: figures that no longer match the records they're
// worked out from, mileages that don't belong to their dates, impossible
// prices, duplicates, and links to parts that are gone.
import { firebaseConfig } from "../firebase-config.js";
import { accessHeaders } from "../notify/access.js";
import { computeFuelStats } from "../stats.js";
import { dataProblems } from "./data-checks.mjs";

const BASE = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents`;

const value = (field) => {
  const [type, raw] = Object.entries(field)[0];
  if (type === "integerValue" || type === "doubleValue") return Number(raw);
  if (type === "nullValue") return null;
  if (type === "arrayValue") return (raw.values || []).map(value);
  if (type === "mapValue") return record(raw.fields);
  return raw;
};
const record = (fields = {}) => Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, value(field)]));

async function list(path) {
  const rows = [];
  let token = "";
  do {
    const response = await fetch(`${BASE}/${path}?pageSize=300${token && `&pageToken=${token}`}`, { headers: accessHeaders() });
    if (!response.ok) throw new Error(`Couldn't read ${path}: ${response.status}`);
    const page = await response.json();
    rows.push(...(page.documents || []).map((doc) => ({ id: doc.name.split("/").pop(), ...record(doc.fields) })));
    token = page.nextPageToken || "";
  } while (token);
  return rows;
}

const [vehicles, parts, serviceNames] = await Promise.all(["vehicles", "parts", "serviceNames"].map(list));
await Promise.all(
  vehicles.map(async (vehicle) => {
    [vehicle.fillups, vehicle.services, vehicle.schedule] = await Promise.all(
      ["fillups", "services", "schedule"].map((sub) => list(`vehicles/${vehicle.id}/${sub}`))
    );
  })
);
const problems = dataProblems({ vehicles, parts, serviceNames });
for (const vehicle of vehicles) console.log(`${vehicle.name}: ${vehicle.fillups.length} fill-ups, ${vehicle.services.length} services, ${computeFuelStats(vehicle.fillups).summary.avgMpg?.toFixed(1) ?? "—"} MPG`);
console.log(problems.length ? `\n${problems.length} to look at:\n${problems.map((line) => `- ${line}`).join("\n")}` : "\nNothing looks wrong.");
