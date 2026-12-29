// A stand-in for the Firebase Firestore web SDK: a real, in-memory,
// writable store with a realistic-ish dataset seeded in, wired up to the
// same functions app.js imports. Routed in for the app's own Firebase SDK
// URLs by tests/helpers/serve.mjs, so the app under test never touches a
// real project.
//
// Two vehicles -- Blue Odyssey has an overdue oil change and a couple of
// scheduled jobs with parts reserved against them; Red Tacoma is caught up,
// so there's always at least one vehicle with nothing due. Parts include one
// with a buy-unit/use-unit conversion (Coolant: counted in gal, used in oz)
// so that feature has something to exercise it against.
//
// Every write is logged (window.__writeLog) and every read counted
// (window.__reads), so a test can assert not just on the end state but on
// how many times something was actually read, or the order two writes
// happened in -- not just that both eventually landed.
const pad = (n) => String(n).padStart(2, "0");
const iso = (offsetDays) => {
  const d = new Date();
  d.setDate(d.getDate() + offsetDays);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};

const DATA = {
  vehicles: [
    {
      id: "v1",
      name: "Blue Odyssey",
      year: 2016,
      make: "Honda",
      model: "Odyssey",
      avgMpg: 22.4,
      odometerMiles: 98450,
      startOdometerMiles: 90000,
      // Matches stats.js's own STATS_VERSION -- already fresh, so loading
      // the garage doesn't also trigger a recomputeSummary() sweep with its
      // own separate per-vehicle reads alongside loadGarage()'s.
      statsVersion: 2,
    },
    {
      id: "v2",
      name: "Red Tacoma",
      year: 2019,
      make: "Toyota",
      model: "Tacoma",
      avgMpg: 19.1,
      odometerMiles: 45300,
      startOdometerMiles: 39000,
      statsVersion: 2,
    },
  ],
  "vehicles/v1/services": [
    {
      id: "s1",
      title: "Oil change",
      status: "done",
      servicedOn: iso(-200),
      odometerMiles: 93000,
      items: [{ title: "Oil change", costCents: 6500, notes: null }],
      costCents: 6500,
    },
    {
      id: "b1",
      title: "Brake pads",
      status: "scheduled",
      dueOn: iso(10),
      dueOdometerMiles: null,
      shop: "Dave's Auto",
      notes: "fronts squealing",
      partsNeeded: [{ partId: "p1", name: "0W-20 oil", unit: "qt", quantity: 2 }],
    },
    {
      id: "b2",
      title: "Wiper blades",
      status: "scheduled",
      dueOn: iso(14),
      dueOdometerMiles: null,
      shop: "Dave's Auto",
      notes: null,
      partsNeeded: [
        { partId: "p1", name: "0W-20 oil", unit: "qt", quantity: 3 },
        { partId: "p2", name: "Oil filter", unit: "each", quantity: 1 },
      ],
    },
  ],
  "vehicles/v1/schedule": [
    { id: "sc1", title: "Oil change", everyMiles: 5000, everyMonths: 6 }, // overdue
    { id: "sc2", title: "Tire rotation", everyMiles: 7500, everyMonths: 12 },
    { id: "sc3", title: "State inspection", everyMonths: 12 },
  ],
  "vehicles/v1/fillups": [
    { id: "f1", filledOn: iso(-180), odometerMiles: 92000, gallons: 14.2, totalCents: 4800, fullTank: true },
    { id: "f2", filledOn: iso(-90), odometerMiles: 95100, gallons: 15.0, totalCents: 5100, fullTank: true },
    { id: "f3", filledOn: iso(-5), odometerMiles: 98450, gallons: 14.8, totalCents: 5000, fullTank: true },
  ],
  "vehicles/v2/services": [
    {
      id: "t1",
      title: "Oil change",
      status: "done",
      servicedOn: iso(-60),
      odometerMiles: 44000,
      items: [{ title: "Oil change", costCents: 5500, notes: null }],
      costCents: 5500,
    },
  ],
  "vehicles/v2/schedule": [{ id: "sd1", title: "Oil change", everyMiles: 5000, everyMonths: 6 }],
  "vehicles/v2/fillups": [
    { id: "g1", filledOn: iso(-200), odometerMiles: 40100, gallons: 16.0, totalCents: 5600, fullTank: true },
    { id: "g2", filledOn: iso(-4), odometerMiles: 45300, gallons: 17.1, totalCents: 5900, fullTank: true },
  ],
  parts: [
    { id: "p1", name: "0W-20 oil", quantity: 8, unit: "qt", minQuantity: 5 },
    { id: "p2", name: "Oil filter", quantity: 4, unit: "each" },
    { id: "p3", name: "Coolant", quantity: 2, unit: "gal", useUnit: "oz", unitsPerBuyUnit: 128, minQuantity: 0.25 },
  ],
  purchases: [
    { id: "pu1", partId: "p1", partName: "0W-20 oil", quantity: 8, unit: "qt", totalCents: 7192, unitCostCents: 899, vendor: "NAPA", purchasedOn: iso(-200), notes: null },
  ],
  serviceNames: [],
};

const listeners = [];
const rows = (path) => (store[path] = Array.isArray(store[path]) ? store[path] : []);
const rawSnapFor = (path) => {
  const docs = rows(path).map((r) => ({ id: r.id, data: () => ({ ...r }), ref: { path, id: r.id } }));
  return { empty: !docs.length, docs, forEach: (fn) => docs.forEach(fn) };
};
const docSnapFor = (path, id) => {
  const row = rows(path).find((r) => r.id === id);
  return { exists: () => !!row, id, data: () => (row ? { ...row } : null) };
};
// A collection-group query matches every stored path whose last segment is
// that name, at any depth -- "vehicles/v1/services", "vehicles/v2/services",
// and so on, all in one pass, the same as Firestore's own collectionGroup().
const rawGroupSnapFor = (name) => {
  const matchingPaths = Object.keys(store).filter((p) => Array.isArray(store[p]) && p.split("/").pop() === name);
  const docs = matchingPaths.flatMap((p) => rows(p).map((r) => ({ id: r.id, data: () => ({ ...r }), ref: { path: p, id: r.id } })));
  return { empty: !docs.length, docs, forEach: (fn) => docs.forEach(fn) };
};

// Just enough of query() for the app's own filters: where (==, >=, <=, >, <),
// orderBy and limit, applied to the same in-memory rows. A doc missing the
// field never matches a where, the same as Firestore.
const COMPARE = { "==": (a, b) => a === b, ">=": (a, b) => a >= b, "<=": (a, b) => a <= b, ">": (a, b) => a > b, "<": (a, b) => a < b };
const constrain = (snap, constraints) => {
  if (!constraints || !constraints.length) return snap;
  let docs = snap.docs.filter((d) =>
    constraints.every((c) => c.type !== "where" || (d.data()[c.field] !== undefined && COMPARE[c.op](d.data()[c.field], c.value)))
  );
  for (const c of constraints.filter((c) => c.type === "orderBy")) {
    docs = [...docs].sort((a, b) => {
      const x = a.data()[c.field];
      const y = b.data()[c.field];
      return (x < y ? -1 : x > y ? 1 : 0) * (c.dir === "desc" ? -1 : 1);
    });
  }
  const cap = constraints.find((c) => c.type === "limit");
  if (cap) docs = docs.slice(0, cap.n);
  return { empty: !docs.length, docs, forEach: (fn) => docs.forEach(fn) };
};
const snapFor = (path, constraints) => constrain(rawSnapFor(path), constraints);
const groupSnapFor = (name, constraints) => constrain(rawGroupSnapFor(name), constraints);
const notify = () =>
  [...listeners].forEach((l) => {
    if (l.type === "doc") l.cb(docSnapFor(l.path, l.id));
    else if (l.type === "collectionGroup") l.cb(groupSnapFor(l.name, l.constraints));
    else l.cb(snapFor(l.path, l.constraints));
  });

// A handful of actions in the app navigate by setting location.search, which
// is a real page reload -- and would otherwise reset this store to its
// seed data on every navigation. Kept in sessionStorage instead, so a test
// that logs a purchase and then follows the app to the Purchases page still
// sees it.
const STORAGE_KEY = "family-garage-test-standard";
const saved = typeof sessionStorage !== "undefined" ? sessionStorage.getItem(STORAGE_KEY) : null;
// A Timestamp keeps its moment as __ts, so one that went through
// sessionStorage (and lost its toDate method to JSON) comes back as a
// Timestamp again rather than an empty object.
const timestamp = (iso) => ({ __ts: iso, toDate: () => new Date(iso) });
const revive = (value) => {
  if (Array.isArray(value)) return value.map(revive);
  if (value && typeof value === "object") {
    if (typeof value.__ts === "string") return timestamp(value.__ts);
    for (const key of Object.keys(value)) value[key] = revive(value[key]);
  }
  return value;
};
const store = saved ? revive(JSON.parse(saved)) : DATA;
const persist = () => {
  try {
    sessionStorage.setItem(STORAGE_KEY, JSON.stringify(store));
  } catch {
    // Private browsing or a disabled sessionStorage -- state just won't
    // survive a reload in that one run, nothing to do about it here.
  }
};
persist();

const reads = { getDocs: {}, getDoc: {}, onSnapshot: {}, updateDoc: {} };
// A filtered read is counted under its filters too -- "purchases?purchasedOn>=…"
// -- so a test can tell a narrow read from a whole-collection one.
const count = (kind, path, constraints) => {
  const where = (constraints || []).filter((c) => c.type === "where").map((c) => `${c.field}${c.op}${c.value}`);
  const key = where.length ? `${path}?${where.join("&")}` : path;
  reads[kind][key] = (reads[kind][key] || 0) + 1;
};
let writeLog = [];
const logWrite = (kind, path, id, patch) => writeLog.push({ kind, path, id, keys: patch ? Object.keys(patch) : [] });

if (typeof window !== "undefined") {
  window.__db = store;
  window.__reads = reads;
  window.__listeners = listeners;
  window.__writeLog = writeLog;
  window.__clearWriteLog = () => {
    writeLog.length = 0;
  };
}

export const initializeApp = () => ({});
export const getFirestore = () => ({});
export const initializeFirestore = (_app, settings) => {
  // Without a local copy: how the app starts again after getting stuck.
  if (typeof window !== "undefined") window.__withoutLocalCopy = !settings?.localCache;
  return {};
};
export const persistentLocalCache = (opts) => opts;
export const persistentSingleTabManager = () => ({});
export const collection = (_db, ...s) => ({ kind: "collection", path: s.join("/") });
export const collectionGroup = (_db, name) => ({ kind: "collectionGroup", name });
export const doc = (_db, ...s) => ({ kind: "doc", path: s.slice(0, -1).join("/"), id: s[s.length - 1] });
export const query = (ref, ...constraints) => ({ ...ref, constraints: [...(ref.constraints || []), ...constraints] });
export const where = (field, op, value) => ({ type: "where", field, op, value });
export const orderBy = (field, dir = "asc") => ({ type: "orderBy", field, dir });
export const limit = (n) => ({ type: "limit", n });
export const getDocs = async (ref) => {
  if (typeof window !== "undefined" && window.__neverAnswer) return new Promise(() => {});
  // A dead connection: live queries draw from the local copy, but a read that
  // waits for the server hangs until the connection is restarted.
  if (typeof window !== "undefined" && window.__serverSilent) await new Promise((resolve) => hungReads.push(resolve));
  if (typeof window !== "undefined" && window.__latency) await new Promise((resolve) => setTimeout(resolve, window.__latency));
  if (ref.kind === "collectionGroup") {
    count("getDocs", `collectionGroup:${ref.name}`, ref.constraints);
    return groupSnapFor(ref.name, ref.constraints);
  }
  count("getDocs", ref.path, ref.constraints);
  return snapFor(ref.path, ref.constraints);
};
export const getDoc = async (ref) => {
  count("getDoc", ref.path);
  return docSnapFor(ref.path, ref.id);
};
export const onSnapshot = (ref, onNext, onError) => {
  // A database that never answers at all: listeners just never fire.
  if (typeof window !== "undefined" && window.__neverAnswer) return () => {};
  // A real project has to be told to index a field for collection-group
  // queries; a test can set this to see what happens before it has been.
  if (ref.kind === "collectionGroup" && ref.constraints?.some((c) => c.type === "where") && typeof window !== "undefined" && window.__noGroupIndex) {
    count("onSnapshot", `collectionGroup:${ref.name}:refused`);
    setTimeout(() => onError?.({ code: "failed-precondition", message: "The query requires an index." }), 0);
    return () => {};
  }
  // Unsubscribing really stops it, so a test can count what's still listening.
  const stopFrom = (length) => {
    const listener = listeners[length];
    return () => {
      const at = listeners.indexOf(listener);
      if (at >= 0) listeners.splice(at, 1);
    };
  };
  const next = listeners.length;
  if (ref.kind === "collectionGroup") {
    count("onSnapshot", `collectionGroup:${ref.name}`, ref.constraints);
    listeners.push({ type: "collectionGroup", name: ref.name, constraints: ref.constraints, cb: onNext });
    setTimeout(() => onNext(groupSnapFor(ref.name, ref.constraints)), window.__latency || 0);
    return stopFrom(next);
  }
  count("onSnapshot", ref.path, ref.constraints);
  if (ref.kind === "doc") {
    listeners.push({ type: "doc", path: ref.path, id: ref.id, cb: onNext });
    setTimeout(() => onNext(docSnapFor(ref.path, ref.id)), window.__latency || 0);
  } else {
    listeners.push({ type: "collection", path: ref.path, constraints: ref.constraints, cb: onNext });
    setTimeout(() => onNext(snapFor(ref.path, ref.constraints)), window.__latency || 0);
  }
  return stopFrom(next);
};
// A slow connection's writes: seen on this device at once, confirmed later.
const confirmed = () => new Promise((resolve) => (window.__confirmAfter ? setTimeout(resolve, window.__confirmAfter) : resolve()));
export const addDoc = async (ref, data) => {
  const id = `new${(store.__seq = (store.__seq || 0) + 1)}`;
  logWrite("addDoc", ref.path, id, data);
  rows(ref.path).push({ id, ...data });
  persist();
  notify();
  await confirmed();
  return { id };
};
export const updateDoc = async (ref, patch) => {
  count("updateDoc", `${ref.path}/${ref.id}`);
  logWrite("updateDoc", ref.path, ref.id, patch);
  const row = rows(ref.path).find((r) => r.id === ref.id);
  if (!row) throw new Error(`no doc ${ref.path}/${ref.id}`);
  for (const [k, v] of Object.entries(patch)) {
    row[k] = v && typeof v === "object" && v.__inc !== undefined ? (Number(row[k]) || 0) + v.__inc : v;
  }
  persist();
  notify();
  await confirmed();
};
export const deleteDoc = async (ref) => {
  logWrite("deleteDoc", ref.path, ref.id, null);
  store[ref.path] = rows(ref.path).filter((r) => r.id !== ref.id);
  persist();
  notify();
  await confirmed();
};
// A real Firestore Timestamp has a toDate() method; anything reading one
// back (export, mainly) should see exactly that shape, not a bare null.
export const serverTimestamp = () => timestamp(new Date().toISOString());
export const increment = (n) => ({ __inc: n });
export const writeBatch = () => {
  const ops = [];
  return {
    set(ref, data) {
      ops.push(() => rows(ref.path).push({ id: ref.id, ...data }));
    },
    update(ref, patch) {
      ops.push(() => {
        const row = rows(ref.path).find((r) => r.id === ref.id);
        if (!row) throw new Error(`no doc ${ref.path}/${ref.id}`);
        for (const [k, v] of Object.entries(patch)) {
          row[k] = v && typeof v === "object" && v.__inc !== undefined ? (Number(row[k]) || 0) + v.__inc : v;
        }
      });
    },
    delete(ref) {
      ops.push(() => {
        store[ref.path] = rows(ref.path).filter((r) => r.id !== ref.id);
      });
    },
    commit: async () => {
      for (const op of ops) op();
      persist();
      notify();
    },
  };
};

// Just enough of runTransaction for the app's own use: reads go through
// getDoc, and the writes queued with update land together once the
// function returns, the same order Firestore would apply them.
export const runTransaction = async (_db, fn) => {
  // Transactions need the server; a test can set this to be offline.
  if (typeof window !== "undefined" && window.__offline) throw new Error("Failed to get document because the client is offline.");
  // A connection that never answers: the transaction just never settles.
  if (typeof window !== "undefined" && window.__txHang) return new Promise(() => {});
  const writes = [];
  const result = await fn({
    get: (ref) => getDoc(ref),
    update: (ref, patch) => writes.push(() => updateDoc(ref, patch)),
  });
  for (const write of writes) await write();
  return result;
};

// The connection check (see keepConnected in app.js). Answers unless a test
// has the server go silent; restarting it is counted.
export const getDocFromServer = () =>
  typeof window !== "undefined" && (window.__neverAnswer || window.__serverSilent) ? new Promise(() => {}) : Promise.resolve({ exists: () => false });
const hungReads = [];
export const disableNetwork = async () => {
  hungReads.splice(0).forEach((resolve) => resolve());
  window.__restarts = (window.__restarts || 0) + 1;
};
export const enableNetwork = async () => {
  window.__serverSilent = false;
};
export const waitForPendingWrites = async () => {};
export const terminate = async () => {};
export const clearIndexedDbPersistence = async () => {
  window.__cleared = true;
};

// This device's own copy: there even when the server says nothing, unless a
// test says it was never made.
export const getDocsFromCache = async (ref) => {
  if (window.__neverAnswer) return new Promise(() => {});
  if (window.__noLocalCopy) return { docs: [], empty: true, size: 0, metadata: { fromCache: true }, forEach() {} };
  return (ref.kind === "collectionGroup" ? groupSnapFor(ref.name, ref.constraints) : snapFor(ref.path, ref.constraints));
};
export const getDocFromCache = async (ref) => {
  if (window.__neverAnswer) return new Promise(() => {});
  if (window.__noLocalCopy) throw new Error("Failed to get document from cache.");
  return docSnapFor(ref.path, ref.id);
};
