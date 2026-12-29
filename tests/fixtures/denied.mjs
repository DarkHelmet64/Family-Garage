// Same two vehicles as standard.mjs's dashboard-relevant data, except the
// fill-ups collection-group query always throws, the same way Firestore
// rejects a read its security rules don't allow -- e.g. the collection-group
// rule for "fillups" not having been (re)published yet. Both vehicles carry
// a pre-computed `nextService` on their own document (the same field
// recomputeSummary() keeps fresh in production), so the garage card list
// needs nothing from fillups to show correctly; only Coming Up, which reads
// services/schedule/fillups as three collection-group queries, is actually
// exercised by the denial. Fill-ups barely feed Coming Up's own math (just
// one of several sources for a vehicle's current odometer reading), so this
// is deliberately a low-stakes collection to deny: the interesting claim
// isn't "the app tolerates missing mileage data", it's "one of the three
// collection-group reads failing doesn't take the other two down with it".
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
      statsVersion: 999,
      nextService: { title: "Oil change", dueOn: iso(-5), dueOdometerMiles: 98000 }, // overdue
    },
    {
      id: "v2",
      name: "Red Tacoma",
      year: 2019,
      make: "Toyota",
      model: "Tacoma",
      avgMpg: 19.1,
      odometerMiles: 51200,
      statsVersion: 999,
      nextService: { title: "State inspection", dueOn: iso(10), dueOdometerMiles: null }, // due soon
    },
  ],
  parts: [],
  "vehicles/v1/services": [{ id: "s1", title: "Oil change", status: "scheduled", dueOn: iso(-5), dueOdometerMiles: 98000, partsNeeded: [] }],
  "vehicles/v1/schedule": [],
  "vehicles/v1/fillups": [],
  "vehicles/v2/services": [{ id: "s2", title: "State inspection", status: "scheduled", dueOn: iso(10), dueOdometerMiles: null, partsNeeded: [] }],
  "vehicles/v2/schedule": [],
  "vehicles/v2/fillups": [],
};

const DENIED_GROUP = "fillups";

const rows = (path) => (store[path] = Array.isArray(store[path]) ? store[path] : []);
const rawSnapFor = (path) => {
  const docs = rows(path).map((r) => ({ id: r.id, data: () => ({ ...r }), ref: { path, id: r.id } }));
  return { empty: !docs.length, docs, forEach: (fn) => docs.forEach(fn) };
};
const docSnapFor = (path, id) => {
  const row = rows(path).find((r) => r.id === id);
  return { exists: () => !!row, id, data: () => (row ? { ...row } : null) };
};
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
const store = DATA;

if (typeof window !== "undefined") window.__db = store;

export const initializeApp = () => ({});
export const getFirestore = () => ({});
export const initializeFirestore = () => ({});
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
  if (ref.kind === "collectionGroup") {
    if (ref.name === DENIED_GROUP) throw new Error("Missing or insufficient permissions.");
    return groupSnapFor(ref.name, ref.constraints);
  }
  return snapFor(ref.path, ref.constraints);
};
export const getDoc = async (ref) => docSnapFor(ref.path, ref.id);
export const onSnapshot = (ref, onNext) => {
  if (ref.kind === "doc") setTimeout(() => onNext(docSnapFor(ref.path, ref.id)), 0);
  else if (ref.kind === "collectionGroup") setTimeout(() => onNext(groupSnapFor(ref.name, ref.constraints)), 0);
  else setTimeout(() => onNext(snapFor(ref.path, ref.constraints)), 0);
  return () => {};
};
export const addDoc = async (ref, data) => {
  const id = `new${(store.__seq = (store.__seq || 0) + 1)}`;
  rows(ref.path).push({ id, ...data });
  return { id };
};
export const updateDoc = async (ref, patch) => {
  const row = rows(ref.path).find((r) => r.id === ref.id);
  if (!row) throw new Error(`no doc ${ref.path}/${ref.id}`);
  for (const [k, v] of Object.entries(patch)) {
    row[k] = v && typeof v === "object" && v.__inc !== undefined ? (Number(row[k]) || 0) + v.__inc : v;
  }
};
export const deleteDoc = async (ref) => {
  store[ref.path] = rows(ref.path).filter((r) => r.id !== ref.id);
};
export const serverTimestamp = () => ({ toDate: () => new Date() });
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
    },
  };
};

// Just enough of runTransaction for the app's own use: reads go through
// getDoc, and the writes queued with update land together once the
// function returns, the same order Firestore would apply them.
export const runTransaction = async (_db, fn) => {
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
export const disableNetwork = async () => {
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
