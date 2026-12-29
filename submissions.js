// Fill-ups and services sent in for approval. What's kept is the sheet as it
// was filled in, not the record it would make: approving it saves that sheet
// the way the owner's own would be, so parts, mileage and due dates all
// follow. This file is only the wording; app.js does the saving.
import { formatISO, formatMiles } from "./format.js";

const list = (value) => (Array.isArray(value) ? value : []);
const money = (dollars) => (dollars === "" || dollars == null ? "" : `$${Number(dollars).toFixed(2)}`);
const miles = (value) => (value === "" || value == null ? "" : formatMiles(Math.round(Number(value))));
const date = (iso) => (iso ? formatISO(iso, { withYear: true }) : "");
const partsText = (parts) =>
  list(parts).map((part) => `${part.quantity} ${part.unit && part.unit !== "each" ? `${part.unit} ` : ""}${part.name}${part.size ? ` ${part.size}` : ""}`).join(", ");
const jobsText = (items) =>
  list(items).filter((item) => item.title).map((item) => `${item.title}${item.costCents ? ` ${money(item.costCents / 100)}` : ""}${item.notes ? ` (${item.notes})` : ""}`).join(", ");
const from = (value) => (value === "shop" ? "The shop" : "Our shelf");

const FACTS = {
  fillup: (v) => [
    ["Date", date(v.filledOn)],
    ["Odometer", miles(v.odometer)],
    ["Gallons", v.gallons === "" || v.gallons == null ? "" : String(Number(v.gallons))],
    ["Total", money(v.total)],
    ["Station", v.station || ""],
    ["Full tank", v.fullTank ? "Yes" : "No"],
    ...(v.countMpg === undefined ? [] : [["Counts toward MPG", v.countMpg ? "Yes" : "No"]]),
  ],
  done: (v) => [
    ["Done", jobsText(v.items)],
    ["Date", date(v.servicedOn)],
    ["Odometer", miles(v.odometer)],
    ["Shop", v.shop || ""],
    ["Labor", money(v.laborCost)],
    ["Parts used", partsText(v.partsUsed)],
    ...(list(v.partsUsed).length ? [["Parts from", from(v.partsFrom)]] : []),
    ["Again in", [miles(v.repeatMiles), v.repeatMonths ? `${v.repeatMonths} months` : ""].filter(Boolean).join(" or ")],
  ],
  plan: (v) => [
    ["Service", v.title || jobsText(v.titles)],
    ["Stage", v.stage === "scheduled" ? "Scheduled" : "Planned"],
    ["Date", date(v.dueOn)],
    ["Due at", miles(v.dueOdometer)],
    ["Shop", v.shop || ""],
    ["Parts needed", partsText(v.partsNeeded)],
    ...(list(v.partsNeeded).length ? [["Parts from", from(v.partsFrom)]] : []),
    ["Notes", v.notes || ""],
  ],
};

const dollars = (cents) => (cents ? String(cents / 100) : "");

// A saved record, as its own sheet would show it, to compare against. The
// extra on a job being marked done is that it had no date or cost yet.
const SHEETS = {
  fillup: (r) => ({ filledOn: r.filledOn, odometer: r.odometerMiles, gallons: r.gallons, total: dollars(r.totalCents), station: r.station, fullTank: r.fullTank !== false }),
  done: (r) => ({
    items: list(r.items).length ? r.items : [{ title: r.title }],
    servicedOn: r.servicedOn,
    odometer: r.odometerMiles,
    shop: r.shop,
    laborCost: dollars(r.laborCostCents),
    partsUsed: r.status === "done" ? r.parts : r.partsNeeded,
    partsFrom: r.partsFrom,
    repeatMiles: r.repeatMiles,
    repeatMonths: r.repeatMonths,
  }),
  plan: (r) => ({ title: r.title, stage: r.committed ? "scheduled" : "planned", dueOn: r.dueOn, dueOdometer: r.dueOdometerMiles, shop: r.shop, partsNeeded: r.partsNeeded, partsFrom: r.partsFrom, notes: r.notes }),
};

// What's being asked for: everything filled in, for something new; only what
// would be different, with what it was, for a change.
export function submissionFacts({ kind, values }, record = null) {
  const now = FACTS[kind](values);
  if (!record) return now.filter(([, text]) => text).map(([label, text]) => ({ label, text }));
  const was = new Map(FACTS[kind](SHEETS[kind](record)));
  const labels = new Set(now.map(([label]) => label));
  const gone = [...was].filter(([label, text]) => text && !labels.has(label)).map(([label]) => [label, ""]);
  return [...now, ...gone]
    .filter(([label, text]) => label !== "Counts toward MPG" && text !== (was.get(label) ?? ""))
    .map(([label, text]) => ({ label, text: text || "—", was: was.get(label) || "—" }));
}

export function submissionTitle(kind, values) {
  if (kind === "fillup") return "Fill-up";
  if (kind === "plan") return values.title || list(values.titles).map((item) => item.title).filter(Boolean).join(", ") || "Service";
  return list(values.items).map((item) => item.title).filter(Boolean).join(", ") || "Service";
}

export const submissionDate = (kind, values) => (kind === "fillup" ? values.filledOn : kind === "done" ? values.servicedOn : values.dueOn) || null;

// "chris" from chris@example.com: enough to tell the family apart.
export const senderName = (email) => String(email || "").split("@")[0] || "Someone";

export function submissionLine({ kind, recordId, title, finishes }) {
  if (kind === "fillup") return recordId ? "Change to a fill-up" : "New fill-up";
  if (!recordId) return kind === "plan" ? `Plan: ${title}` : title;
  return `${finishes ? "Done" : "Change"}: ${title}`;
}
