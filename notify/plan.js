// What a day's notification says, worked out from the same list as Needs
// attention. Nothing here reads or sends anything: see send.mjs for that.
import { attentionItems, dateAfterDays, setAsideByPart, normalizeJob, partKind } from "../stats.js";
import { formatISO } from "../format.js";
import { submissionLine, senderName } from "../submissions.js";

// Something that's gone from the list this long is new if it comes back. Any
// sooner it's likely the same thing: a mileage estimate wobbling over the
// line, or a plan made and taken back. "Not now" lasts longer than this, so
// what was put off is mentioned again when it returns.
const FORGET_AFTER_DAYS = 7;
const MAX_LINES = 6;
const DEFAULT_HOUR = 7;

// Everything worth saying today, most pressing first. `key` is what makes one
// new; `vehicleIds` is who it's about, null for the whole garage.
export function garageEvents({ vehicles, parts, serviceNames }, today = new Date()) {
  const items = attentionItems({
    vehicles,
    parts,
    serviceNames,
    setAside: setAsideByPart(vehicles.flatMap((vehicle) => vehicle.services || [])),
    today,
  });
  const now = dateAfterDays(0, today);
  const tomorrow = dateAfterDays(1, today);
  const events = [];

  for (const item of items) {
    const name = item.vehicleName;
    const add = (rank, key, title, body, line) =>
      events.push({ rank, key: `${item.vehicleId}|${key}`, vehicleIds: [item.vehicleId], title, body, line });

    // A job is due whether or not it's been planned, and planning it doesn't
    // make that news again.
    const jobTitle = item.type === "due" ? item.row.title : item.service?.title;
    const status = item.type === "due" ? item.row.status.key : item.type === "short" || item.type === "ready" ? item.status : null;
    if (status === "overdue") {
      add(3, `overdue:${normalizeJob(jobTitle)}`, `${jobTitle} is overdue`, name, `Overdue: ${jobTitle} (${name})`);
    } else if (status === "soon") {
      add(4, `soon:${normalizeJob(jobTitle)}`, `${jobTitle} is due soon`, name, `Due soon: ${jobTitle} (${name})`);
    }

    if (item.type === "booked" && (item.service.dueOn === now || item.service.dueOn === tomorrow)) {
      const isToday = item.service.dueOn === now;
      const when = isToday ? "Today" : "Tomorrow";
      const at = item.service.shop && !/^home$/i.test(item.service.shop.trim()) ? ` at ${item.service.shop}` : "";
      add(
        isToday ? 0 : 1,
        `${isToday ? "day" : "before"}:${item.service.id}:${item.service.dueOn}`,
        `${when}: ${jobTitle}`,
        `${name}${at}`,
        `${when}: ${jobTitle} (${name})`
      );
    }
    if (item.type === "past") {
      const on = formatISO(item.service.dueOn, { withYear: false });
      add(2, `past:${item.service.id}:${item.service.dueOn}`, `Did you finish ${jobTitle}?`, `${name} · it was scheduled for ${on}`, `Finished? ${jobTitle} (${name}), scheduled ${on}`);
    }
    if (item.type === "mpg") {
      add(5, "mpg", `Gas mileage is down ${item.percent}%`, `${name} · check the tire pressure`, `Gas mileage down ${item.percent}%: ${name}`);
    }
    if (item.type === "gas") {
      add(6, "gas", `No fill-up logged in ${item.since} days`, name, `No fill-up logged in ${item.since} days: ${name}`);
    }
    if (item.type === "shop") {
      for (const need of item.needs) {
        const part = parts.find((candidate) => candidate.id === need.partId);
        if (!part || partKind(part) === "tool") continue;
        events.push({
          rank: 7,
          key: `low:${part.id}`,
          vehicleIds: part.fitsVehicleIds?.length ? part.fitsVehicleIds : null,
          store: item.store,
          part: [part.name, part.size].filter(Boolean).join(" "),
        });
      }
    }
  }
  return events.sort((a, b) => a.rank - b.rank);
}

// What one device hears: only its vehicles, only what it hasn't been told.
// `seen` is what to remember for next time.
export function planForDevice(device, events, today = new Date()) {
  const now = dateAfterDays(0, today);
  const cutoff = dateAfterDays(-FORGET_AFTER_DAYS, today);
  const mine = events.filter(
    (event) => !device.vehicleIds || !event.vehicleIds || event.vehicleIds.some((id) => device.vehicleIds.includes(id))
  );
  const before = Object.fromEntries(Object.entries(device.seen || {}).filter(([, on]) => on > cutoff));
  const fresh = mine.filter((event) => !(event.key in before));
  return {
    seen: { ...before, ...Object.fromEntries(mine.map((event) => [event.key, now])) },
    message: fresh.length ? compose(fresh) : null,
  };
}

function compose(events) {
  // One line per store, however many parts it's for.
  const lines = [];
  const stores = new Map();
  for (const event of events) {
    if (event.part === undefined) lines.push(event);
    else stores.set(event.store, [...(stores.get(event.store) || []), event.part]);
  }
  for (const [store, names] of stores) {
    const list = names.slice(0, 3).join(", ") + (names.length > 3 ? ` and ${names.length - 3} more` : "");
    lines.push({
      title: store ? `Running low: buy at ${store}` : "Running low",
      body: list,
      line: `Running low${store ? ` (${store})` : ""}: ${list}`,
    });
  }
  const url = lines.length === stores.size ? "./?parts&low" : "./";
  if (lines.length === 1) return { title: lines[0].title, body: lines[0].body, url };
  const shown = lines.slice(0, lines.length > MAX_LINES ? MAX_LINES - 1 : MAX_LINES);
  return {
    title: `${lines.length} things for the garage`,
    body: [...shown.map((entry) => entry.line), ...(shown.length < lines.length ? [`and ${lines.length - shown.length} more`] : [])].join("\n"),
    url,
  };
}

// What's waiting for the owner's approval, told to their own devices as it
// comes in rather than once a day. Sending one again makes it news again.
export function planForApprovals(device, submissions, today = new Date()) {
  const now = dateAfterDays(0, today);
  const waiting = submissions.filter((row) => row.status === "waiting");
  const seen = device.seen || {};
  const keyOf = (row) => `approve:${row.id}:${row.timesSent || 1}`;
  const fresh = waiting.filter((row) => !(keyOf(row) in seen));
  if (!fresh.length) return { seen, message: null };
  const line = (row) => `${submissionLine(row)} (${row.vehicleName}), from ${senderName(row.byEmail)}`;
  const shown = fresh.slice(0, MAX_LINES).map(line);
  return {
    seen: { ...seen, ...Object.fromEntries(waiting.map((row) => [keyOf(row), now])) },
    message: {
      title: fresh.length === 1 ? "Waiting for your approval" : `${fresh.length} waiting for your approval`,
      body: [...shown, ...(fresh.length > shown.length ? [`and ${fresh.length - shown.length} more`] : [])].join("\n"),
      url: "./",
    },
  };
}

// The day and hour it is where a device is.
export function localTime(timeZone, at = new Date()) {
  const options = { timeZone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit" };
  let parts;
  try {
    parts = new Intl.DateTimeFormat("en-US", options).formatToParts(at);
  } catch {
    parts = new Intl.DateTimeFormat("en-US", { ...options, timeZone: "America/New_York" }).formatToParts(at);
  }
  const get = (type) => parts.find((part) => part.type === type).value;
  return { day: `${get("year")}-${get("month")}-${get("day")}`, hour: Number(get("hour")) };
}

// The job runs every hour and this lets one a day through: the first from the
// hour the device picked, on its own clock. A run that's late or fails is made up
// for by the next.
export function isDue(device, at = new Date()) {
  const { day, hour } = localTime(device.timeZone, at);
  const from = Number.isInteger(device.notifyHour) ? device.notifyHour : DEFAULT_HOUR;
  return hour >= from && device.lastCheckedOn !== day;
}
