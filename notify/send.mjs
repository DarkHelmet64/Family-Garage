// Sends the day's notifications. Run by .github/workflows/notify.yml; see
// access.js for how it reaches the database.
//
// This repository's logs are public, so only counts are printed: never a
// vehicle, a part, or a device's address.
import { pathToFileURL } from "node:url";
import webpush from "web-push";
import { firebaseConfig } from "../firebase-config.js";
import { VAPID_PUBLIC_KEY } from "../push-config.js";
import { historySummary } from "../stats.js";
import { accessHeaders } from "./access.js";
import { garageEvents, planForDevice, planForApprovals, isDue, localTime } from "./plan.js";
import { OWNER } from "../family.js";

const ROOT = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents`;

export function decode(value) {
  const [kind, raw] = Object.entries(value)[0];
  if (kind === "integerValue" || kind === "doubleValue") return Number(raw);
  if (kind === "nullValue") return null;
  if (kind === "arrayValue") return (raw.values || []).map(decode);
  if (kind === "mapValue") return decodeFields(raw.fields);
  return raw;
}
const decodeFields = (fields = {}) => Object.fromEntries(Object.entries(fields).map(([key, value]) => [key, decode(value)]));

async function request(url, options = {}) {
  const response = await fetch(url, { signal: AbortSignal.timeout(30000), ...options, headers: { ...accessHeaders(), ...options.headers } });
  // The address says which record, so it stays out of the message.
  if (!response.ok) throw Object.assign(new Error(`Firestore answered ${response.status}`), { firestoreStatus: response.status });
  return response.json();
}

async function list(path) {
  const docs = [];
  let pageToken = "";
  do {
    const page = await request(`${ROOT}/${path}?pageSize=300${pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : ""}`);
    for (const entry of page.documents || []) docs.push({ ...decodeFields(entry.fields), id: entry.name.split("/").pop() });
    pageToken = page.nextPageToken || "";
  } while (pageToken);
  return docs;
}

// Read whole rather than from the summaries kept on each vehicle, which can
// be from an older version of the app.
async function loadGarage() {
  const [vehicles, parts, serviceNames] = await Promise.all(["vehicles", "parts", "serviceNames"].map(list));
  return {
    parts,
    serviceNames,
    vehicles: await Promise.all(
      vehicles.map(async (vehicle) => {
        const [services, schedule, fillups] = await Promise.all(
          ["services", "schedule", "fillups"].map((name) => list(`vehicles/${vehicle.id}/${name}`))
        );
        const readings = [vehicle.startOdometerMiles, ...fillups.map((f) => f.odometerMiles), ...services.map((s) => s.odometerMiles)].filter(Number.isFinite);
        return {
          id: vehicle.id,
          name: vehicle.name,
          year: vehicle.year ?? null,
          snoozed: vehicle.snoozed || {},
          odometerMiles: readings.length ? Math.max(...readings) : null,
          services,
          schedule,
          fillups,
          ...historySummary(services, fillups),
        };
      })
    ),
  };
}

const firestore = {
  devices: () => list("devices"),
  garage: loadGarage,
  submissions: () => list("submissions"),
  remember: (id, { seen, day }) =>
    // Only if it's still there: one turned off a moment ago stays off.
    request(`${ROOT}/devices/${id}?updateMask.fieldPaths=seen&updateMask.fieldPaths=lastCheckedOn&currentDocument.exists=true`, {
      method: "PATCH",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        fields: {
          lastCheckedOn: day ? { stringValue: day } : { nullValue: null },
          seen: { mapValue: { fields: Object.fromEntries(Object.entries(seen).map(([key, on]) => [key, { stringValue: on }])) } },
        },
      }),
    }),
  forget: (id) => request(`${ROOT}/devices/${id}`, { method: "DELETE" }),
};

export async function run({ store = firestore, send, at = new Date(), test = false }) {
  const counts = { devices: 0, sent: 0, quiet: 0, removed: 0, failed: 0 };
  // One address is one device, however many times it was saved.
  const devices = [...new Map((await store.devices()).map((device) => [device.endpoint, device])).values()];
  counts.devices = devices.length;

  // Approvals go out on every run. What was said is remembered on the device
  // before the daily look below, which keeps it.
  const owners = test ? [] : devices.filter((device) => device.uid === OWNER);
  // Rules from before approvals refuse this; the daily ones still go.
  const submissions = owners.length ? await store.submissions().catch(() => []) : [];
  for (const device of owners) {
    const { hour } = localTime(device.timeZone, at);
    if (hour < 7 || hour >= 22) continue;
    const { message, seen } = planForApprovals(device, submissions, at);
    if (!message) continue;
    try {
      await send(device, message);
      device.seen = seen;
      await store.remember(device.id, { seen, day: device.lastCheckedOn ?? null });
      counts.sent++;
    } catch (err) {
      // A dead address is cleared by the daily look.
      if (err.statusCode === 404 || err.statusCode === 410) continue;
      counts.failed++;
      console.error(`One device failed (${err.statusCode || err.name})`);
    }
  }

  const waiting = test ? devices : devices.filter((device) => isDue(device, at));
  const garage = waiting.length && !test ? await store.garage() : null;

  for (const device of waiting) {
    try {
      const { day } = localTime(device.timeZone, at);
      // Noon on the device's own date, so "today" is its today whatever clock
      // this is running on.
      const [year, month, date] = day.split("-").map(Number);
      const today = new Date(year, month - 1, date, 12);
      const { message, seen } = test
        ? { message: { title: "Family Garage", body: "Test: notifications are reaching this device.", url: "./" } }
        : planForDevice(device, garageEvents(garage, today), today);
      if (message) await send(device, message);
      counts[message ? "sent" : "quiet"]++;
      if (!test) await store.remember(device.id, { seen, day });
    } catch (err) {
      // Gone for good: the app was deleted, or notifications were turned off
      // in the device's settings. Anything else is tried again next hour.
      if (err.statusCode === 404 || err.statusCode === 410) {
        await store.forget(device.id).catch(() => {});
        counts.removed++;
      } else {
        counts.failed++;
        console.error(`One device failed (${err.statusCode || err.name})`);
      }
    }
  }
  return counts;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  // A failure is only reported as one when someone's testing it: from the
  // timer it would be an email from GitHub every few minutes. The app says so
  // itself when a device's daily look stops coming.
  const testing = process.env.NOTIFY_TEST === "true";
  process.on("uncaughtException", (err) => {
    console.error(`Stopped: ${err.message}`);
    process.exit(testing ? 1 : 0);
  });
  const notSetUp = (why) => {
    console.error(`${why} See Notifications in the README.`);
    process.exit(testing ? 1 : 0);
  };
  const privateKey = (process.env.VAPID_PRIVATE_KEY || "").trim();
  if (!privateKey) notSetUp("The VAPID_PRIVATE_KEY secret isn't set on this repository.");
  await firestore.devices().catch((err) => {
    if (err.firestoreStatus !== 403) throw err;
    notSetUp("The database refused: it's locked and the FIREBASE_SERVICE_ACCOUNT secret isn't set, or its rules don't cover devices yet.");
  });
  webpush.setVapidDetails("https://github.com/DarkHelmet64/Family-Garage", VAPID_PUBLIC_KEY, privateKey);
  const counts = await run({
    test: testing,
    send: (device, message) =>
      webpush.sendNotification({ endpoint: device.endpoint, keys: device.keys }, JSON.stringify(message), { TTL: 43200, timeout: 30000 }),
  });
  console.log(Object.entries(counts).map(([name, count]) => `${name}: ${count}`).join(", "));
  if (counts.failed && testing) process.exitCode = 1;
}
