import { initializeApp } from "https://www.gstatic.com/firebasejs/12.19.0/firebase-app.js";
import {
  getFirestore,
  initializeFirestore,
  persistentLocalCache,
  persistentSingleTabManager,
  disableNetwork,
  enableNetwork,
  getDocFromServer,
  getDocFromCache,
  getDocsFromCache,
  waitForPendingWrites,
  terminate,
  clearIndexedDbPersistence,
  collection,
  collectionGroup,
  doc,
  addDoc,
  updateDoc,
  deleteDoc,
  getDoc,
  getDocs as readDocs,
  onSnapshot as listen,
  serverTimestamp,
  writeBatch,
  increment,
  query,
  where,
} from "https://www.gstatic.com/firebasejs/12.19.0/firebase-firestore.js";
import { firebaseConfig } from "./firebase-config.js";
import { VAPID_PUBLIC_KEY } from "./push-config.js";
import { startSignIn, isSignedIn, signOutHere, renderSignIn, userId, userEmail } from "./signin.js";
import { isMember } from "./family.js";
import { submissionFacts, submissionTitle, submissionDate, submissionLine, senderName } from "./submissions.js";

import {
  isoToDate,
  isoFromDate,
  formatUSD,
  formatPricePerGallon,
  dollarsToCents,
  formatMiles,
  formatGallons,
  formatMpg,
  formatISO,
  todayISO,
  addMonthsISO,
  relativeDayLabel,
} from "./format.js";
import {
  escapeHtml,
  buildModal,
  showToast,
  openAlertModal,
  openConfirmModal,
  openPickerModal,
  openPhotoViewer,
  openFormModal,
  lockForms,
  formsAreLocked,
  openQrModal,
  mpgChartSvg,
  usageUnit,
  toBuyUnits,
  toUsageUnits,
} from "./ui.js";
import {
  computeFuelStats,
  serviceStatus,
  compareServices,
  serviceItems,
  itemsTotalCents,
  totalServiceCostCents,
  visitTitle,
  looksDerived,
  undoDerivedTitle,
  scheduleRows,
  normalizeJob,
  lastDoneFor,
  isLowStock,
  partKind,
  upcomingWork,
  shelfShortages,
  attentionItems,
  historySummary,
  jobsToSchedule,
  consumedBy,
  neededBy,
  plannedFor,
  setAsideByPart,
  committedByPart,
  committedFor,
  isCommitted,
  serviceStage,
  legacyReservedByPart,
  freeQuantity,
  serviceNameReport,
  serviceNameSuggestions,
  defaultPartsFor,
  inferPartJobs,
  lastDoneByJob,
  milesPerDay,
  STATS_VERSION,
  partLedger,
  mileageDoubt,
  priceDoubt,
} from "./stats.js";

const app = initializeApp(firebaseConfig);
const onSignInChange = startSignIn(app);

// Cached locally so the app can still read what it already has -- and queue
// up writes -- with no signal, which is the usual case standing next to a
// car. One tab at a time holds that copy; another opened alongside it works
// straight from the server. They used to share it, but then only one of them
// talks to the server, and when that one had been killed or frozen without
// letting go -- what an iPhone or iPad does to an app put away -- the next to
// open sat waiting on it. A browser that can't do IndexedDB at all (very old
// Safari) just gets memory-only.
//
// Started again after getting stuck (see keepConnected), it goes without the
// local copy and asks for updates in plain requests rather than one held open.
const SKIP_LOCAL_COPY = "skipLocalCopy";
let db;
try {
  db = sessionFlag(SKIP_LOCAL_COPY)
    ? initializeFirestore(app, { experimentalForceLongPolling: true })
    : initializeFirestore(app, {
        localCache: persistentLocalCache({ tabManager: persistentSingleTabManager() }),
      });
} catch (err) {
  console.warn("Offline persistence isn't available here -- falling back to memory-only.", err);
  db = getFirestore(app);
}

// A relative path, not "/sw.js" -- this can be hosted at a subpath (GitHub
// Pages serves a repo at yourname.github.io/family-garage/), and a rooted
// path would ask for a scope the page isn't allowed to claim there. Nothing
// here waits on this; it's purely a repeat-visit speed and offline-shell
// optimization, never a requirement to run.
if ("serviceWorker" in navigator) {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("sw.js").catch((err) => console.warn("Service worker registration failed", err));
  });
}

// Which page is showing, read from the address each time it changes.
let $app = document.getElementById("app");
let params;
let vehicleId;
let isNewVehiclePage;
let isSchedulePage;
let isPartsPage;
let isPurchasesPage;
let isNamesPage;
let isServicePage;
let isHistoryPage;

function readAddress() {
  params = new URLSearchParams(location.search);
  vehicleId = params.get("vehicle");
  isNewVehiclePage = params.has("new");
  isSchedulePage = params.has("schedule");
  isPartsPage = params.has("parts");
  isPurchasesPage = params.has("purchases");
  isNamesPage = params.has("names");
  isServicePage = params.has("service");
  isHistoryPage = params.has("history");
}

// ---------------------------------------------------------------------------
// Moving between pages
//
// Every page has its own address, but going from one to another doesn't
// reload: that meant starting the Firebase SDK, reopening the local copy of
// the database and reconnecting on every tap, which was slow on a phone and
// gave Safari a fresh chance to stall each time. The page is swapped in place
// instead, over the one open connection.
// ---------------------------------------------------------------------------

// An app left open would otherwise never pick up a new version, so once it's
// been running this long the next tap is a real load.
const RELOAD_AFTER_MS = 60 * 60 * 1000;
const startedAt = Date.now();

// What the page on screen is listening to, stopped when it's left.
const pageListeners = new Set();

function onSnapshot(ref, onNext, onError) {
  let live = true;
  const unsubscribe = listen(
    ref,
    (snap) => {
      if (!live) return;
      onNext(snap);
    },
    (err) => {
      if (!live) return;
      if (onError) onError(err);
      else console.error("A live read failed", err);
    }
  );
  const stop = () => {
    live = false;
    pageListeners.delete(stop);
    unsubscribe();
  };
  pageListeners.add(stop);
  return stop;
}

// While the connection is being restarted a read is answered from the local
// copy, which is what lets a stuck page draw. Nothing found there may only
// mean it was never copied, so that's asked again once reconnected.
async function getDocs(ref) {
  const snap = await readDocs(ref);
  if (!restarting || !snap.empty || !snap.metadata?.fromCache) return snap;
  await restarting;
  return readDocs(ref);
}

// For getting something on screen: when the server hasn't answered in a
// moment, what this device already has does instead. Nothing found there
// means waiting on, as before. Never for working out what gets saved: the
// copy can be missing records nobody has looked at on this device.
const SOON_MS = 1500;

function orOwnCopy(fromServer, readCopy, isEmpty) {
  return new Promise((resolve, reject) => {
    fromServer.then(resolve, reject);
    wait(SOON_MS)
      .then(readCopy)
      .then((copy) => !isEmpty(copy) && resolve(copy))
      .catch(() => {});
  });
}
const getDocsSoon = (ref) => orOwnCopy(getDocs(ref), () => getDocsFromCache(ref), (snap) => snap.empty);
const getDocSoon = (ref) => orOwnCopy(getDoc(ref), () => getDocFromCache(ref), (snap) => !snap.exists());

// A tap that has to wait for its records says so, rather than doing nothing.
// The sheet it shows also takes any further taps, which otherwise each opened
// their own once the answer came. Cancelled, or with the page left by then,
// what was tapped is dropped instead of opening over something else.
const SHOW_WAIT_MS = 150;
let waitingFor = null;

class Dropped extends Error {}
window.addEventListener("unhandledrejection", (event) => {
  if (event.reason instanceof Dropped) event.preventDefault();
});

async function whileOpening(work) {
  if (waitingFor) throw new Dropped();
  const token = (waitingFor = {});
  const page = $app;
  let sheet = null;
  let slow = null;
  let drop;
  const dropped = new Promise((_resolve, reject) => {
    drop = () => reject(new Dropped());
  });
  dropped.catch(() => {});
  token.drop = drop;
  const show = setTimeout(() => {
    sheet = buildModal(
      `<p class="opening" role="status">Opening…</p>
      <div class="modal-actions"><button type="button" class="secondary" data-cancel>Cancel</button></div>`,
      { onDismiss: drop }
    );
    sheet.classList.add("waiting");
    sheet.querySelector("[data-cancel]").addEventListener("click", drop);
    keepConnected();
    slow = setTimeout(() => {
      sheet.querySelector(".opening").textContent = "This is taking longer than it should. Check your connection, or reload.";
      sheet
        .querySelector(".modal-actions")
        .insertAdjacentHTML("beforeend", `<button type="button" data-reload>Reload</button>`);
      sheet.querySelector("[data-reload]").addEventListener("click", () => location.reload());
    }, STUCK_AFTER_MS);
  }, SHOW_WAIT_MS);
  try {
    const result = await Promise.race([work, dropped]);
    if (!page.isConnected) throw new Dropped();
    return result;
  } finally {
    clearTimeout(show);
    clearTimeout(slow);
    sheet?.remove();
    if (waitingFor === token) waitingFor = null;
  }
}

const appFolder = (pathname) => pathname.replace(/index\.html$/, "");

function goTo(href) {
  const url = new URL(href, location.href);
  if (Date.now() - startedAt > RELOAD_AFTER_MS && navigator.onLine) {
    location.assign(url);
    return;
  }
  if (url.href !== location.href) history.pushState(null, "", url);
  showPage();
  window.scrollTo(0, 0);
}

function showPage() {
  waitingFor?.drop();
  [...pageListeners].forEach((stop) => stop());
  document.querySelectorAll(".overlay, .suggest-panel").forEach((el) => el.remove());
  // A fresh element, so the last page's click handlers go with it, and
  // anything of its still finishing can tell it's no longer on screen.
  const fresh = $app.cloneNode(false);
  $app.replaceWith(fresh);
  $app = fresh;
  shopsElsewhere = shopsReading = null; // worked out for one vehicle's page
  readAddress();
  limitToMember(isMember(userId()));
  if (!isSignedIn() && !sessionFlag(SKIP_SIGN_IN) && !isConfigMissing()) {
    document.getElementById("tabs")?.remove();
    document.body.classList.remove("has-tabs");
    showSignIn(fresh);
    return;
  }
  route();
  offerReloadIfStuck(fresh);
  keepConnected();
}

// Until the database is locked to the family login (see firestore.rules), a
// device can go on without it, so nobody is shut out while it's being set up.
const SKIP_SIGN_IN = "skipSignIn";

function showSignIn(page) {
  renderSignIn(page, {
    // Anything saved here before there was a login is waiting under no name,
    // and would go on waiting once there is one.
    beforeSignIn: () => Promise.race([waitForPendingWrites(db), wait(ANSWER_WITHIN_MS)]).catch(() => {}),
    stillOpen: async () => (await askDatabase()) === 200,
    skip: () => {
      setSessionFlag(SKIP_SIGN_IN);
      showPage();
    },
  });
}

async function confirmSignOut() {
  const sent = await Promise.race([waitForPendingWrites(db).then(() => true, () => false), wait(ANSWER_WITHIN_MS).then(() => false)]);
  const ok = await openConfirmModal({
    title: "Sign out on this device?",
    message: sent
      ? "Your records stay safe online. This device's copy is removed, and you'll need the family password to get back in."
      : "Some changes made on this device haven't been sent yet, and signing out now loses them. Wait until you have a signal if you can.",
    confirmLabel: sent ? "Sign out" : "Sign out anyway",
    danger: !sent,
  });
  if (!ok) return;
  await signOutHere();
  await terminate(db);
  await clearIndexedDbPersistence(db).catch((err) => console.warn("Couldn't clear this device's copy", err));
  location.reload();
}

document.addEventListener("click", (event) => {
  if (event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  const link = event.target.closest("a[href]");
  if (!link || link.target || link.hasAttribute("download")) return;
  const url = new URL(link.href);
  if (url.origin !== location.origin || appFolder(url.pathname) !== appFolder(location.pathname)) return;
  event.preventDefault();
  goTo(url.href);
});
window.addEventListener("popstate", showPage);

// Common services, offered as a datalist so the same wording gets reused across
// vehicles instead of "Oil change" / "oil chg" / "Oil".
const SERVICE_SUGGESTIONS = [
  "Oil change",
  "Tire rotation",
  "New tires",
  "Brake pads",
  "State inspection",
  "Registration renewal",
  "Engine air filter",
  "Cabin air filter",
  "Battery",
  "Wiper blades",
  "Transmission fluid",
  "Coolant flush",
  "Spark plugs",
  "Alignment",
];

// Which screen this is. Called from the very bottom of the file rather than
// here, so that the whole module -- every const included -- is initialized
// before a render runs. A snapshot callback that fires straight away would
// otherwise reach state declared further down before it exists.
function route() {
  if (isConfigMissing()) {
    renderConfigMissing();
    return;
  }
  mountTabs(currentTab());
  if (isNewVehiclePage) {
    renderNewVehicleView();
  } else if (isPartsPage) {
    renderPartsView();
  } else if (isPurchasesPage) {
    renderPurchasesView();
  } else if (isNamesPage) {
    renderServiceNamesView();
  } else if (isServicePage) {
    renderServiceView();
  } else if (isHistoryPage) {
    renderHistoryView();
  } else if (vehicleId && isSchedulePage) {
    renderScheduleView(vehicleId);
  } else if (vehicleId) {
    renderVehicleView(vehicleId);
  } else {
    renderGarageView();
  }
}

// ---------------------------------------------------------------------------
// The tab bar
//
// Four places, the same on every page: a bar along the bottom of a phone, a
// sidebar down the left of a wider screen. It lives outside #app, so a page
// redrawing itself never takes the way out with it. Each is a plain link --
// every page is its own URL, as it always was, so Back and bookmarks work.
// ---------------------------------------------------------------------------

const TAB_ICONS = {
  garage: '<path d="M3 10l9-6 9 6v10a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M7 21v-7h10v7"/>',
  service: '<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.5 2.5-2.4-.6-.6-2.4z"/>',
  inventory: '<path d="M21 8l-9-5-9 5 9 5z"/><path d="M3 8v8l9 5 9-5V8"/><path d="M12 13v8"/>',
  history: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>',
};

const TABS = [
  { key: "garage", label: "Garage", href: "./" },
  { key: "service", label: "Service", href: "?service" },
  { key: "inventory", label: "Inventory", href: "?parts" },
  { key: "history", label: "History", href: "?history" },
];

function currentTab() {
  if (isServicePage || isSchedulePage || isNamesPage) return "service";
  if (isPartsPage || isPurchasesPage) return "inventory";
  if (isHistoryPage) return "history";
  return "garage";
}

function mountTabs(current) {
  const existing = document.getElementById("tabs");
  if (existing) {
    existing.querySelectorAll("[data-tab]").forEach((link) => {
      if (link.dataset.tab === current) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    });
    return;
  }
  const nav = document.createElement("nav");
  nav.id = "tabs";
  nav.className = "tabs";
  nav.setAttribute("aria-label", "Main");
  nav.innerHTML =
    `<div class="tabs-brand">Family Garage</div>` +
    TABS.map(
      (tab) => `<a href="${tab.href}" data-tab="${tab.key}"${tab.key === current ? ' aria-current="page"' : ""}>
        <svg aria-hidden="true" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor"
             stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${TAB_ICONS[tab.key]}</svg>
        <span>${tab.label}</span>
      </a>`
    ).join("");
  document.body.appendChild(nav);
  document.body.classList.add("has-tabs");
}

function isConfigMissing() {
  return !firebaseConfig.apiKey || firebaseConfig.apiKey.startsWith("YOUR_");
}

function renderConfigMissing() {
  $app.innerHTML = `
    <h1><span class="emoji">🚗</span>Family Garage</h1>
    <div class="card">
      <p>This app isn't connected to a database yet.</p>
      <p class="hint">Fill in <code>firebase-config.js</code> with your free Firebase project's
      web config, then reload this page. See README.md for step-by-step setup instructions.</p>
    </div>
  `;
}

function siteUrl() {
  const url = new URL(location.href);
  url.search = "";
  return url.toString();
}

// The order vehicles are listed in, wherever they're listed. By name, so it
// doesn't shift about as the numbers change -- and shared, so the garage
// screen's two lists can't disagree about which car comes first.
const byVehicleName = (a, b) => String(a.name || "").localeCompare(String(b.name || ""));

function vehicleSubtitle(data) {
  return [data.year, data.make, data.model].filter(Boolean).join(" ");
}

// ---------------------------------------------------------------------------
// Garage view: every vehicle, with what it needs
// ---------------------------------------------------------------------------

function renderGarageView() {
  $app.innerHTML = `
    <div class="page-head">
      <h1>Garage</h1>
      <button class="ghost" id="more-btn">More</button>
    </div>
    <div id="vehicle-list"><p class="loading">Loading…</p></div>
    <section id="approvals" hidden></section>
    <section id="coming-up" hidden>
      <h2>Needs attention</h2>
      <div id="coming-up-body"><p class="loading small">Reading the whole garage…</p></div>
    </section>
  `;

  document.getElementById("more-btn").addEventListener("click", openGarageMenu);
  watchSubmissions(document.getElementById("approvals"));
  const listEl = document.getElementById("vehicle-list");
  watchVehicles((vehicles) => {
    document.getElementById("coming-up").hidden = !vehicles.length;
    if (!vehicles.length) {
      listEl.innerHTML = `
        <p class="empty">No vehicles yet.</p>
        <div class="single-action"><a class="btn" href="?new">+ Add a vehicle</a></div>
      `;
      return;
    }
    listEl.innerHTML = vehicles.map(vehicleCardHtml).join("");
    drawDueBadges();
    refreshStaleSummaries(vehicles);
    listEl.querySelectorAll(".vehicle-row").forEach((row) => {
      row.addEventListener("click", () => {
        goTo(`?vehicle=${row.dataset.id}`);
      });
    });
  }, listEl);
}

// The vehicles, live, for a screen that also works out what's coming up.
// Coming up rides on this listener's own first snapshot instead of reading
// the vehicles collection a second time -- resolved once, from whichever
// fires first: real data, an empty garage, or a read error. Later live
// updates to the list don't re-resolve it; Coming up is a one-shot read,
// same as it's always been.
function watchVehicles(onVehicles, listEl) {
  let resolveVehicles;
  const firstVehiclesSnapshot = new Promise((resolve) => {
    resolveVehicles = resolve;
  });
  mountComingUp(firstVehiclesSnapshot);

  onSnapshot(
    collection(db, "vehicles"),
    (snap) => {
      const vehicles = [];
      snap.forEach((docSnap) => vehicles.push({ id: docSnap.id, ...docSnap.data() }));
      vehicles.sort(byVehicleName);
      onVehicles(vehicles);
      resolveVehicles(vehicles);
    },
    (err) => {
      listEl.innerHTML = `<p class="empty">Couldn't load your vehicles.<br /><span class="hint">${escapeHtml(err.message)}</span></p>`;
      resolveVehicles([]);
    }
  );
}

// The garage list reads only the vehicle documents -- the MPG and next-service
// figures on them are kept up to date by recomputeSummary() on every write, so
// showing ten vehicles is one query rather than thirty. Its right-hand end is
// a fill-up for that vehicle, one tap from opening the app at the pump.
function vehicleCardHtml(vehicle) {
  const subtitle = vehicleSubtitle(vehicle);
  const lastFill = vehicle.lastFilledOn ? formatISO(vehicle.lastFilledOn, { withYear: "auto" }) : null;

  return `
    <div class="card vehicle-card">
      <div class="vehicle-row" data-id="${vehicle.id}" role="link" tabindex="0">
        <div class="vehicle-main">
          <span class="vehicle-name">${escapeHtml(vehicle.name)}</span>
          ${subtitle ? `<span class="vehicle-sub">${escapeHtml(subtitle)}</span>` : ""}
          <span class="due-badge" data-due-for="${vehicle.id}"></span>
        </div>
        <div class="vehicle-stats">
          <span class="stat-big">${formatMpg(vehicle.avgMpg ?? null)}</span>
          <span class="stat-label">avg MPG</span>
          <span class="stat-odo">${formatMiles(vehicle.odometerMiles ?? null)}</span>
        </div>
      </div>
      <button class="vehicle-fuel" data-act="garage-fillup" data-id="${vehicle.id}"
              aria-label="Log a fill-up for ${escapeHtml(vehicle.name)}">
        <span class="fuel-icon" aria-hidden="true">⛽</span>
        <span class="fuel-label">Fill-up</span>
        ${lastFill ? `<span class="fuel-last">${escapeHtml(lastFill)}</span>` : ""}
      </button>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Service: everything planned, scheduled and due, across the garage
// ---------------------------------------------------------------------------

function renderServiceView() {
  $app.innerHTML = `
    <div class="page-head">
      <h1>Service</h1>
      <button data-act="garage-service">+ New service</button>
    </div>
    <div id="service-vehicles" class="chip-row" hidden></div>
    <section id="open-services" class="bare">
      <div id="open-services-body"><p class="loading small">Reading the whole garage…</p></div>
    </section>
    <section id="due-list" hidden>
      <div class="due-head">
        <h2>Due by the schedule</h2>
        <button class="secondary small" data-act="service-schedule">🗓️ Service schedule</button>
      </div>
      <div id="due-body"></div>
    </section>
    <p class="hint service-foot">The jobs each vehicle has had done are in <a href="?history">History</a>. <a href="?names">Service names</a> keeps the wording the same across vehicles.</p>
  `;
  mountComingUp(null);
}

// "due Sep 4 · in 12 days", "due at 52,000 mi · 340 mi away", or both.
function dueSummary(service, odometerMiles) {
  const parts = [];
  if (service.dueOn) parts.push(`due ${formatISO(service.dueOn, { withYear: "auto" })} (${relativeDayLabel(service.dueOn)})`);
  if (service.dueOdometerMiles !== null && service.dueOdometerMiles !== undefined) {
    const left = odometerMiles !== null ? service.dueOdometerMiles - odometerMiles : null;
    const distance =
      left === null ? "" : left > 0 ? ` (${formatMiles(left)} away)` : ` (${formatMiles(-left)} past)`;
    parts.push(`due at ${formatMiles(service.dueOdometerMiles)}${distance}`);
  }
  return parts.join(" · ") || "no due date set";
}

// A vehicle whose cached figures were worked out by an older version of the
// maths is brought up to date here, once, in the background: the snapshot
// listener above redraws the card as soon as the new numbers land. Without
// this, the list would go on showing the old average until something else
// happened to write to that vehicle -- and would disagree with the vehicle's
// own page, which computes from the fill-ups every time.
const refreshingSummaries = new Set();

function refreshStaleSummaries(vehicles) {
  if (isMember(userId())) return;
  for (const vehicle of vehicles) {
    if (vehicle.statsVersion === STATS_VERSION || refreshingSummaries.has(vehicle.id)) continue;
    refreshingSummaries.add(vehicle.id);
    recomputeSummary(vehicle.id).catch(() => {
      // Leave it stale rather than hammering a failing connection; the next
      // visit tries again.
      refreshingSummaries.delete(vehicle.id);
    });
  }
}

// ---------------------------------------------------------------------------
// Notifications on this device
//
// The browser gives this device an address; it's kept in `devices` with the
// vehicles it wants to hear about and the hour it wants to, and
// notify/send.mjs sends to it once a day. Which record is this device's own is remembered here.
// ---------------------------------------------------------------------------

const DEVICE_KEY = "family-garage-device";

// 5 AM to 9 PM: any later and a run that's behind would land on the next day.
const NOTIFY_HOURS = Array.from({ length: 17 }, (_x, i) => i + 5);
const hourLabel = (hour) => `${hour % 12 || 12} ${hour < 12 ? "AM" : "PM"}`;

function thisDevice() {
  try {
    return JSON.parse(localStorage.getItem(DEVICE_KEY)) || null;
  } catch {
    return null;
  }
}

function rememberDevice(device) {
  if (device) localStorage.setItem(DEVICE_KEY, JSON.stringify(device));
  else localStorage.removeItem(DEVICE_KEY);
}

// Why this device can't have them, in words that say what to do; null if it can.
function notificationBlocker() {
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) {
    // An iPad's Safari calls itself a Mac.
    const apple = /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
    return apple
      ? "On an iPhone or iPad, notifications only work from the Home Screen app. Tap Share, then Add to Home Screen, open Family Garage from its new icon, and come back to More → Notifications. It needs iOS 16.4 or newer."
      : "This browser can't receive notifications. Try Chrome, Edge or Firefox.";
  }
  if (Notification.permission === "denied") {
    return "Notifications are blocked for Family Garage. Allow them in this device's settings, under Notifications, then try again.";
  }
  return null;
}

async function pushSubscription() {
  const registration = (await navigator.serviceWorker.getRegistration()) || (await navigator.serviceWorker.register("sw.js"));
  await navigator.serviceWorker.ready;
  const current = await registration.pushManager.getSubscription();
  const padded = VAPID_PUBLIC_KEY.replace(/-/g, "+").replace(/_/g, "/");
  return (
    current ||
    registration.pushManager.subscribe({
      userVisibleOnly: true,
      applicationServerKey: Uint8Array.from(atob(padded), (char) => char.charCodeAt(0)),
    })
  );
}

const subscriptionFields = (subscription) => {
  const { endpoint, keys } = subscription.toJSON();
  return { endpoint, keys, timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York", uid: userId() };
};

async function openNotificationSettings() {
  const blocker = notificationBlocker();
  if (blocker) return openAlertModal(blocker);

  const [vehicles, saved] = await Promise.all([
    getDocs(collection(db, "vehicles")).then((snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byVehicleName)),
    thisDevice() ? getDoc(doc(db, "devices", thisDevice().id)) : null,
  ]);
  // Gone from the list means they stopped arriving, so it's off.
  const device = saved?.exists() && Notification.permission === "granted" ? { id: saved.id || thisDevice().id, ...saved.data() } : null;
  const late = device?.lastCheckedOn && device.lastCheckedOn < addDaysISO(todayISO(), -2);
  const values = await openFormModal({
    title: "Notifications",
    hint: [
      "Once a day at most, only when there's something new: jobs due or overdue, scheduled jobs, parts running low, and gas mileage or fill-ups that look off.",
      device ? "They're on for this device." : null,
      late ? `The last daily check was ${formatISO(device.lastCheckedOn)}, so something has stopped it. Look at the Notifications job under Actions on GitHub.` : null,
    ]
      .filter(Boolean)
      .join(" "),
    fields: [
      {
        name: "vehicleIds",
        label: "Tell this device about",
        type: "checks",
        value: device?.vehicleIds || vehicles.map((vehicle) => vehicle.id),
        options: vehicles.map((vehicle) => ({ value: vehicle.id, label: vehicle.name })),
      },
      {
        name: "notifyHour",
        label: "What time",
        type: "select",
        value: String(device?.notifyHour ?? 7),
        options: NOTIFY_HOURS.map((hour) => ({ value: String(hour), label: hourLabel(hour) })),
        hint: "It comes soon after this, sometimes up to an hour or so late.",
      },
    ],
    canSave: true,
    submitLabel: device ? "Save" : "Turn on",
    destructive: device ? { label: "Turn off on this device" } : null,
    validate: (v) => (v.vehicleIds.length ? null : "Pick at least one vehicle."),
  });
  if (!values) return;

  if (values.__destructive) {
    await deleteDoc(doc(db, "devices", device.id));
    rememberDevice(null);
    await pushSubscription().then((subscription) => subscription.unsubscribe()).catch(() => {});
    showToast("Notifications are off on this device");
    return;
  }

  // Straight from the tap, before anything is waited for: Safari won't ask
  // otherwise.
  if ((await Notification.requestPermission()) !== "granted") {
    await openAlertModal("Notifications weren't allowed, so nothing was turned on.");
    return;
  }
  // All of them ticked means all of them, so one added later is included.
  const vehicleIds = values.vehicleIds.length === vehicles.length ? null : values.vehicleIds;
  let subscription;
  try {
    subscription = await pushSubscription();
  } catch (err) {
    console.warn("Couldn't get a push address", err);
    await openAlertModal("This device couldn't sign up for notifications. Check its connection and try again.");
    return;
  }
  const fields = { ...subscriptionFields(subscription), vehicleIds, notifyHour: Number(values.notifyHour) };
  try {
    if (device) await updateDoc(doc(db, "devices", device.id), fields);
    else {
      const ref = await addDoc(collection(db, "devices"), { ...fields, seen: {}, lastCheckedOn: null, createdAt: serverTimestamp() });
      rememberDevice({ id: ref.id, endpoint: fields.endpoint, uid: fields.uid });
    }
  } catch (err) {
    if (err?.code !== "permission-denied") throw err;
    await openAlertModal("Notifications need the newest database rules. Publish firestore.rules from the repo in your Firebase console, then turn them on again.");
    return;
  }
  if (device) return showToast("Saved");
  rememberDevice({ id: thisDevice().id, endpoint: fields.endpoint, uid: fields.uid });
  const registration = await navigator.serviceWorker.ready;
  await registration
    .showNotification("Notifications are on", { body: `You'll hear from Family Garage after ${hourLabel(fields.notifyHour)} when there's something new.`, icon: "icons/icon-192.png", tag: "garage" })
    .catch(() => {});
  showToast("Notifications are on");
}

// A browser can hand a device a new address at any time; the old one just
// stops working. Checked on opening the app, and only written if it changed.
async function keepPushAddressCurrent() {
  const device = thisDevice();
  if (!device || notificationBlocker() || Notification.permission !== "granted") return;
  const fields = subscriptionFields(await pushSubscription());
  if (fields.endpoint === device.endpoint && fields.uid === (device.uid ?? null)) return;
  await updateDoc(doc(db, "devices", device.id), fields);
  rememberDevice({ id: device.id, endpoint: fields.endpoint, uid: fields.uid });
}

function openGarageMenu() {
  openPickerModal({
    title: "More",
    options: [
      ...(isMember(userId()) ? [] : [{ value: "new", label: "+ Add a vehicle" }]),
      { value: "notifications", label: "🔔 Notifications" },
      { value: "names", label: "🏷️ Service names" },
      { value: "export", label: "⬇️ Export data" },
      ...(isMember(userId()) ? [] : [{ value: "repair-jobs", label: "🔧 Fill in which job parts went on" }]),
      { value: "qr", label: "Show QR code" },
      ...(isSignedIn() ? [{ value: "sign-out", label: "Sign out on this device" }] : []),
    ],
  }).then((choice) => {
    if (choice === "new") goTo("?new");
    else if (choice === "notifications") openNotificationSettings().catch(reportActionFailure);
    else if (choice === "names") goTo("?names");
    else if (choice === "export") exportAllData().catch(reportActionFailure);
    else if (choice === "repair-jobs") repairPartJobs().catch(reportActionFailure);
    else if (choice === "qr") openQrModal(siteUrl(), "Scan to open Family Garage");
    else if (choice === "sign-out") confirmSignOut().catch(reportActionFailure);
  });
}

// ---------------------------------------------------------------------------
// Filling in which job parts went on, for visits saved before that was
// recorded. A one-off someone starts from the More menu, never something
// that runs by itself: it says what it found and asks before writing, only
// fills in what the evidence settles (see inferPartJobs), and lists the rest
// for picking by hand. The stock log's job entries for those visits are
// renamed to match. Nothing about any count moves.
// ---------------------------------------------------------------------------

async function repairPartJobs() {
  const [vehicleSnap, servicesSnap, scheduleSnap, namesSnap, logSnap] = await Promise.all([
    getDocs(collection(db, "vehicles")),
    getDocs(collectionGroup(db, "services")),
    getDocs(collectionGroup(db, "schedule")),
    getDocs(collection(db, "serviceNames")).catch(() => ({ docs: [] })),
    getDocs(query(collection(db, "purchases"), where("kind", "==", "job"))).catch(() => ({ docs: [] })),
  ]);
  const vehicleIdOf = (docSnap) => docSnap.ref.path.split("/")[1];
  const vehicleName = (id) => vehicleSnap.docs.find((d) => d.id === id)?.data().name || "A vehicle since removed";
  const records = servicesSnap.docs.map((d) => ({ id: d.id, vehicleId: vehicleIdOf(d), ...d.data() }));
  const schedule = scheduleSnap.docs.map((d) => ({ vehicleId: vehicleIdOf(d), ...d.data() }));
  const names = namesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));

  // The same precedence the sheets use: a vehicle's own schedule entry's
  // parts, or else the job name's saved kit.
  const usualParts = (vehicleId, job) => {
    const own = schedule.find((entry) => entry.vehicleId === vehicleId && normalizeJob(entry.title) === normalizeJob(job));
    const kit = asList(own?.partsNeeded).length ? own.partsNeeded : defaultPartsFor(names, job, vehicleId) || [];
    return asList(kit)
      .map((used) => used && used.partId)
      .filter(Boolean);
  };
  const { fixes, unclear } = inferPartJobs(records, usualParts);

  // Job entries in the stock log written for these visits, renamed to the
  // part's own job -- matched by vehicle, date and part, and only where that
  // points at exactly one visit and one job.
  const repaired = new Map(fixes.map((fix) => [`${fix.vehicleId}/${fix.id}`, fix.parts]));
  const logFixes = [];
  for (const entrySnap of logSnap.docs) {
    const entry = entrySnap.data();
    const visits = records.filter(
      (record) =>
        record.status === "done" &&
        record.vehicleId === entry.vehicleId &&
        record.servicedOn === entry.purchasedOn &&
        serviceItems(record).filter((item) => item.title).length > 1
    );
    if (visits.length !== 1) continue;
    const parts = repaired.get(`${visits[0].vehicleId}/${visits[0].id}`) || asList(visits[0].parts);
    const jobs = [...new Set(parts.filter((used) => used && used.partId === entry.partId && used.forJob).map((used) => used.forJob))];
    if (jobs.length === 1 && jobs[0] !== entry.serviceTitle) logFixes.push({ id: entrySnap.id, serviceTitle: jobs[0] });
  }

  const filled = fixes.reduce((sum, fix) => sum + fix.filled, 0);
  const leftOver = unclear.reduce((sum, visit) => sum + visit.parts.length, 0);
  const plural = (n, word) => `${n} ${word}${n === 1 ? "" : "s"}`;
  if (!filled && !logFixes.length) {
    return showPartJobRepairResult(
      leftOver
        ? `Nothing could be filled in for certain. ${plural(leftOver, "part")} on ${plural(unclear.length, "visit")} still need a job picked by hand:`
        : "Every part on a visit with more than one job already says which job it went on. Nothing to fill in.",
      unclear,
      vehicleName
    );
  }

  const confirmed = await openConfirmModal({
    title: "Fill in which job parts went on?",
    message:
      `${plural(filled, "part")} on ${plural(fixes.length, "visit")} can be matched to their job from each job's usual parts and your other visits.` +
      (leftOver ? ` ${plural(leftOver, "part")} on ${plural(unclear.length, "visit")} aren't clear and will be left for you to pick.` : "") +
      " Nothing on the shelf changes.",
    confirmLabel: "Fill them in",
  });
  if (!confirmed) return;

  for (const fix of fixes) {
    await updateDoc(doc(db, "vehicles", fix.vehicleId, "services", fix.id), { parts: fix.parts });
  }
  for (const fix of logFixes) {
    await updateDoc(doc(db, "purchases", fix.id), { serviceTitle: fix.serviceTitle }).catch((err) =>
      console.warn("Couldn't rename a stock-log entry", fix.id, err)
    );
  }
  showPartJobRepairResult(
    `Filled in ${plural(filled, "part")} on ${plural(fixes.length, "visit")}.` +
      (leftOver ? ` These still need a job picked by hand — open the visit and choose one under Parts used:` : ""),
    unclear,
    vehicleName
  );
}

function showPartJobRepairResult(message, unclear, vehicleName) {
  const rows = unclear
    .map(
      (visit) => `
      <div class="row">
        <div class="row-main">
          <span class="row-title-text">${escapeHtml(`${vehicleName(visit.vehicleId)} · ${visit.title || "Service"}`)}</span>
          <span class="row-meta">${escapeHtml([formatISO(visit.servicedOn), visit.parts.join(", ")].filter(Boolean).join(" · "))}</span>
        </div>
      </div>`
    )
    .join("");
  const overlay = buildModal(`
    <h2>Which job parts went on</h2>
    <p class="hint">${escapeHtml(message)}</p>
    ${rows ? `<div class="list">${rows}</div>` : ""}
    <div class="modal-actions"><button id="repair-done">OK</button></div>
  `);
  overlay.querySelector("#repair-done").addEventListener("click", () => overlay.remove());
}

// ---------------------------------------------------------------------------
// Export: everything in the database, as one JSON file to keep as a backup.
//
// Receipt photos are left out -- fetching every service's own photos
// subcollection would multiply the reads by a lot for what's usually the
// least essential thing to have offline, and a data URL apiece would make
// the file huge. Everything else -- vehicles, their services, schedule and
// fill-ups, the parts shelf, the purchase log, service names -- is included.
// ---------------------------------------------------------------------------

async function exportAllData() {
  const [vehiclesSnap, partsSnap, purchasesSnap, namesSnap] = await Promise.all([
    getDocs(collection(db, "vehicles")),
    getDocs(collection(db, "parts")),
    getDocs(collection(db, "purchases")),
    getDocs(collection(db, "serviceNames")),
  ]);

  const vehicles = await Promise.all(
    vehiclesSnap.docs.map(async (vehicleDoc) => {
      const [servicesSnap, scheduleSnap, fillupsSnap] = await Promise.all([
        getDocs(collection(db, "vehicles", vehicleDoc.id, "services")),
        getDocs(collection(db, "vehicles", vehicleDoc.id, "schedule")),
        getDocs(collection(db, "vehicles", vehicleDoc.id, "fillups")),
      ]).catch((err) => {
        // One vehicle's read trouble shouldn't lose every other vehicle's
        // export -- it's noted on the vehicle itself instead.
        console.warn(`Couldn't fully read ${vehicleDoc.id} for export`, err);
        return null;
      });
      const rows = (snap) => (snap ? snap.docs.map((d) => ({ id: d.id, ...d.data() })) : []);
      return {
        id: vehicleDoc.id,
        ...vehicleDoc.data(),
        services: rows(servicesSnap),
        schedule: rows(scheduleSnap),
        fillups: rows(fillupsSnap),
        ...(servicesSnap ? {} : { exportIncomplete: true }),
      };
    })
  );

  const data = {
    exportedAt: new Date().toISOString(),
    vehicles,
    parts: partsSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    purchases: purchasesSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    serviceNames: namesSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
  };

  const blob = new Blob([JSON.stringify(jsonSafe(data), null, 2)], { type: "application/json" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `family-garage-export-${todayISO()}.json`;
  document.body.appendChild(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  showToast("Export downloaded");
}

// Firestore hands back its own Timestamp objects for serverTimestamp()
// fields, which don't read as plain data. Anything shaped like one becomes
// the ISO string it represents; everything else passes through untouched.
function jsonSafe(value) {
  if (value === null || typeof value !== "object") return value;
  if (typeof value.toDate === "function") return value.toDate().toISOString();
  if (Array.isArray(value)) return value.map(jsonSafe);
  const out = {};
  for (const [key, val] of Object.entries(value)) out[key] = jsonSafe(val);
  return out;
}

// ---------------------------------------------------------------------------
// Service names
//
// The same job ends up typed a few different ways over the years -- "Oil chg",
// "oil change", "Oil Change" -- and everything that matches on a job's name --
// the schedule deciding what's already booked, the suggestion list, what
// shows in Coming up -- treats each spelling as a different job. This is a
// register of every name in the garage: tap one to see which vehicles carry
// it and when it was last actually done on each, or fix it everywhere at
// once -- the schedule entry, the booked job, and every past visit that used
// it, on every vehicle. Merge picks up where a single rename leaves off, for
// when more than two spellings need folding into one in a single pass.
//
// Read once when the page opens, the same as the look-ahead and for the same
// reason: answering it needs every vehicle's schedule and service records, not
// just the vehicle documents, so there's real reading to do first.
// ---------------------------------------------------------------------------

function renderServiceNamesView() {
  $app.innerHTML = `
    <a class="back-link" href="./">&larr; Garage</a>
    <h1><span class="emoji">🏷️</span>Service names</h1>
    <p class="hint">Every job name in use across the garage, plus any added ahead of time. Tap one to
    see which vehicles carry it and when it was last done. Star a name to favorite it — that's what
    the service schedule's dropdown offers. Edit or merge changes every schedule entry, booked job,
    and past visit that used it — on every vehicle.</p>
    <div id="names-list"><p class="loading">Reading the whole garage…</p></div>
  `;

  const state = {
    vehicles: [],
    serviceNames: [],
    parts: [],
    report: [],
    expandedNames: new Set(),
    mergeMode: false,
    mergeSelected: new Set(),
  };

  $app.addEventListener("click", (event) => {
    const target = event.target.closest("[data-act]");
    if (!target) return;
    Promise.resolve(handleNamesAction(target.dataset.act, target.dataset.id, state)).catch(reportActionFailure);
  });

  state.reload = () =>
    loadGarage()
      .then((loaded) => {
        state.vehicles = loaded.vehicles;
        state.serviceNames = loaded.serviceNames;
        state.parts = loaded.parts;
        renderNamesList(state);
      })
      .catch((err) => {
        const listEl = document.getElementById("names-list");
        if (!listEl) return;
        listEl.innerHTML =
          `<p class="empty">Couldn't read the whole garage.<br /><span class="hint">${escapeHtml(err.message)}</span></p>`;
      });

  state.reload();
}

function handleNamesAction(action, id, state) {
  switch (action) {
    case "toggle-name":
      if (state.expandedNames.has(id)) state.expandedNames.delete(id);
      else state.expandedNames.add(id);
      renderNamesList(state);
      return null;
    case "add-name":
      return openServiceNameForm(null, state);
    case "edit-name":
      return openServiceNameForm(state.report.find((row) => row.key === id) || null, state);
    case "start-merge":
      state.mergeMode = true;
      state.mergeSelected = new Set();
      renderNamesList(state);
      return null;
    case "cancel-merge":
      state.mergeMode = false;
      state.mergeSelected = new Set();
      renderNamesList(state);
      return null;
    case "toggle-merge-select":
      if (state.mergeSelected.has(id)) state.mergeSelected.delete(id);
      else state.mergeSelected.add(id);
      renderNamesList(state);
      return null;
    case "do-merge":
      return handleMergeAction(state);
    default:
      return null;
  }
}

function renderNamesList(state) {
  state.report = serviceNameReport(state.vehicles, state.serviceNames);
  const listEl = document.getElementById("names-list");
  if (!listEl) return;

  const header = `
    <div class="section-title row-title">
      <span>${state.report.length} name${state.report.length === 1 ? "" : "s"}</span>
      <div class="heading-actions">
        ${state.mergeMode ? "" : `<button class="secondary small" data-act="add-name">+ Add name</button>`}
        ${
          state.report.length > 1
            ? `<button class="secondary small" data-act="${state.mergeMode ? "cancel-merge" : "start-merge"}">${state.mergeMode ? "Cancel" : "Merge"}</button>`
            : ""
        }
      </div>
    </div>`;

  if (!state.report.length) {
    listEl.innerHTML =
      header +
      `<p class="empty small"><strong>+ Add name</strong> above, or a name shows up here as soon as a
       vehicle has a schedule entry or a service record.</p>`;
    return;
  }

  listEl.innerHTML = `
    ${header}
    ${
      state.mergeMode
        ? `<p class="hint">Two or more names for the same job? Pick them and merge into
           one — you choose which spelling wins.</p>`
        : ""
    }
    <div class="list">${state.report.map((entry) => nameRowHtml(entry, state)).join("")}</div>
    ${
      state.mergeMode && state.mergeSelected.size > 1
        ? `<button class="secondary full-action" data-act="do-merge">Merge ${state.mergeSelected.size} names</button>`
        : ""
    }
  `;
}

function nameRowHtml(entry, state) {
  const meta = [
    `${entry.vehicles} vehicle${entry.vehicles === 1 ? "" : "s"}`,
    `${entry.records} record${entry.records === 1 ? "" : "s"}`,
    entry.fitsVehicleIds ? `only on ${entry.fitsVehicleIds.length}` : null,
  ]
    .filter(Boolean)
    .join(" · ");
  const star = entry.favorite ? "★ " : "";

  if (state.mergeMode) {
    const picked = state.mergeSelected.has(entry.key);
    return `
      <div class="row tappable ${picked ? "picked" : ""}" data-act="toggle-merge-select" data-id="${escapeHtml(entry.key)}">
        <input class="row-check" type="checkbox" tabindex="-1" ${picked ? "checked" : ""} />
        <div class="row-main">
          <span class="row-title-text">${star}${escapeHtml(entry.name)}</span>
          <span class="row-meta">${meta}</span>
        </div>
      </div>
    `;
  }

  const open = state.expandedNames.has(entry.key);
  return `
    <div class="row tappable" data-act="toggle-name" data-id="${escapeHtml(entry.key)}" aria-expanded="${open}">
      <div class="row-main">
        <span class="row-title-text">${star}${escapeHtml(entry.name)}</span>
        <span class="row-meta">${meta}</span>
      </div>
      <div class="row-side">
        <span class="status-caret">${open ? "▾" : "▸"}</span>
        <button class="secondary small" data-act="edit-name" data-id="${escapeHtml(entry.key)}">Edit</button>
      </div>
    </div>
    ${open ? `<div class="list status-jobs">${nameDetailHtml(entry, state.vehicles)}</div>` : ""}
  `;
}

// Which vehicles carry this name, and when it was last actually done on each
// -- the drill-down a bare count can't answer. "Last done" only counts a
// completed record; a schedule entry or a booked-but-not-done job that shares
// the name still puts the vehicle in the list, just with nothing done yet.
function nameDetailHtml(entry, vehicles) {
  const rows = entry.vehicleIds
    .map((id) => vehicles.find((v) => v.id === id))
    .filter(Boolean)
    .sort((a, b) => a.name.localeCompare(b.name));

  return rows
    .map((vehicle) => {
      const last = lastDoneFor(entry.key, vehicle.services || []);
      const lastText = last
        ? `last done ${[
            last.servicedOn ? formatISO(last.servicedOn) : null,
            last.odometerMiles !== null ? `at ${formatMiles(last.odometerMiles)}` : null,
          ]
            .filter(Boolean)
            .join(" ")}`
        : "not logged yet";
      return `
        <div class="row plan-row">
          <div class="row-main">
            <span class="row-title-text">${escapeHtml(vehicle.name)}</span>
            <span class="row-meta">${escapeHtml(lastText)}</span>
          </div>
          <div class="row-side">
            <a class="ghost btn" href="?vehicle=${encodeURIComponent(vehicle.id)}">Open</a>
          </div>
        </div>
      `;
    })
    .join("");
}

// Two or more existing names, folded into whichever one the person picks --
// same underlying rewrite as a single rename, just aimed at every loser in
// one pass instead of asking for each by hand. Favorite and vehicle scope
// carry forward too: a favorite loser keeps the winner favorited, and an
// unrestricted loser keeps the winner unrestricted even if it was scoped on
// its own -- merging is never how a name quietly loses reach.
async function handleMergeAction(state) {
  if (state.mergeSelected.size < 2) return;
  const entries = state.report.filter((row) => state.mergeSelected.has(row.key));

  const winnerKey = await openPickerModal({
    title: "Merge as which name?",
    options: entries.map((row) => ({
      value: row.key,
      label: `${row.name} (${row.vehicles} vehicle${row.vehicles === 1 ? "" : "s"} · ${row.records} record${row.records === 1 ? "" : "s"})`,
    })),
  });
  if (!winnerKey) return;

  const winner = entries.find((row) => row.key === winnerKey);
  let recordsTouched = 0;
  const touchedVehicleIds = new Set();
  for (const loser of entries) {
    if (loser.key === winner.key) continue;
    const result = await renameServiceEverywhere(state.vehicles, loser.name, winner.name);
    recordsTouched += result.records;
    result.vehicleIds.forEach((id) => touchedVehicleIds.add(id));
  }
  // Once per vehicle for the whole merge, not once per losing name folded
  // into it -- a vehicle touched by three renames only needs its summary to
  // reflect where it ended up, not each step along the way.
  await Promise.all([...touchedVehicleIds].map((id) => recomputeSummary(id)));

  const favorite = entries.some((row) => row.favorite);
  const unrestricted = entries.some((row) => !row.fitsVehicleIds);
  const fitsVehicleIds = unrestricted ? [] : [...new Set(entries.flatMap((row) => row.fitsVehicleIds || []))];
  await saveServiceName(winner, { name: winner.name, favorite, fitsVehicleIds });
  for (const loser of entries) {
    if (loser.key === winner.key || !loser.id) continue;
    await deleteDoc(doc(db, "serviceNames", loser.id));
  }

  showToast(
    recordsTouched
      ? `Merged into "${winner.name}" — ${recordsTouched} record${recordsTouched === 1 ? "" : "s"} updated`
      : "Nothing needed changing"
  );

  state.mergeMode = false;
  state.mergeSelected = new Set();
  await state.reload();
}

// Creates or saves over a name's own doc in the shared list -- an existing
// doc is updated in place, a name that's only ever been derived from usage
// gets one for the first time.
async function saveServiceName(entry, payload) {
  if (entry?.id) await updateDoc(doc(db, "serviceNames", entry.id), payload);
  else await addDoc(collection(db, "serviceNames"), { ...payload, createdAt: serverTimestamp() });
}

// One form for both a brand new name and editing one already in use --
// adding just skips the everywhere-rewrite a text change would otherwise
// trigger, since there's nowhere yet for a new name to appear.
async function openServiceNameForm(entry, state) {
  const values = await openFormModal({
    title: entry ? "Edit service name" : "Add a service name",
    hint: entry
      ? `Changes every "${entry.name}" across ${entry.vehicles} vehicle${entry.vehicles === 1 ? "" : "s"} if you rename it — the schedule entry, any booked job, and every past visit that used it.`
      : "Adds a name to the list, ready to pick from before it's ever been logged.",
    fields: [
      {
        name: "name",
        label: "Name",
        type: "text",
        value: entry?.name || "",
        suggestions: state.report.map((row) => row.name),
      },
      {
        name: "favorite",
        label: "Favorite",
        type: "checkbox",
        value: entry?.favorite || false,
        hint: "Favorites are what the service schedule's dropdown offers.",
      },
      {
        name: "fitsVehicleIds",
        label: "Applies to",
        type: "checks",
        value: entry?.fitsVehicleIds || [],
        options: [...state.vehicles].sort(byVehicleName).map((vehicle) => ({ value: vehicle.id, label: vehicle.name })),
        hint: "Pick none and it's offered for every vehicle.",
      },
      {
        name: "defaultParts",
        label: "Usual parts (optional)",
        type: "parts",
        value: entry?.defaultParts || [],
        catalogue: state.parts || [],
        hint: "Loaded in automatically wherever this name is picked or typed for a service -- as long as no parts have been added there yet.",
      },
    ],
    submitLabel: entry ? "Save changes" : "Add it",
    validate: (v) => (v.name ? null : "What should it be called?"),
  });
  if (!values) return;

  const renaming = entry && normalizeJob(values.name) !== normalizeJob(entry.name);
  const result = renaming ? await renameServiceEverywhere(state.vehicles, entry.name, values.name) : null;
  if (result) await Promise.all(result.vehicleIds.map((id) => recomputeSummary(id)));

  await saveServiceName(entry, {
    name: values.name,
    favorite: !!values.favorite,
    defaultParts: (values.defaultParts || []).map(({ partId, quantity }) => ({ partId, quantity })),
    fitsVehicleIds: values.fitsVehicleIds || [],
  });

  showToast(
    !entry
      ? "Added"
      : result?.vehicles
        ? `Renamed on ${result.vehicles} vehicle${result.vehicles === 1 ? "" : "s"} — ${result.records} record${result.records === 1 ? "" : "s"} updated`
        : "Saved"
  );
  await state.reload();
}

// Rewrites `oldName` to `newName` everywhere it appears: the schedule entries
// that name it, the booked jobs that name it, every item on a past visit that
// named it, and which job a booked part was for, since that's recorded by name
// too. Matching is case-and-spacing-insensitive, the same rule scheduling
// already uses to decide two jobs are the same one -- so this doubles as a way
// to normalize stray casing even when the name you type back is the one
// already showing.
//
// One batch per vehicle that actually needs a write, so a vehicle the name
// never touched costs nothing.
async function renameServiceEverywhere(vehicles, oldName, newName) {
  const wanted = normalizeJob(oldName);
  let recordsTouched = 0;
  // Which vehicles actually changed -- handed back rather than recomputed
  // here, so a caller renaming several names in one go (merging) can recompute
  // each vehicle once for the whole batch instead of once per name.
  const touchedVehicleIds = [];

  for (const vehicle of vehicles) {
    const batch = writeBatch(db);
    let touchedThisVehicle = false;

    for (const entry of vehicle.schedule || []) {
      if (normalizeJob(entry.title) !== wanted || entry.title === newName) continue;
      batch.update(doc(db, "vehicles", vehicle.id, "schedule", entry.id), { title: newName });
      touchedThisVehicle = true;
      recordsTouched += 1;
    }

    for (const record of vehicle.services || []) {
      const ref = doc(db, "vehicles", vehicle.id, "services", record.id);

      if (record.status !== "done") {
        if (normalizeJob(record.title) !== wanted || record.title === newName) continue;
        batch.update(ref, { title: newName });
        touchedThisVehicle = true;
        recordsTouched += 1;
        continue;
      }

      const patch = {};
      let changed = false;

      if (Array.isArray(record.items) && record.items.length) {
        let itemsChanged = false;
        const items = record.items.map((item) => {
          if (normalizeJob(item.title) !== wanted || item.title === newName) return item;
          itemsChanged = true;
          return { ...item, title: newName };
        });
        if (itemsChanged) {
          patch.items = items;
          // The record's own title tracks its first named item -- see
          // visitTitle -- so a rename that touches that item keeps it in
          // step rather than leaving it to read the old name.
          patch.title = visitTitle(items);
          changed = true;
        }
      } else if (normalizeJob(record.title) === wanted && record.title !== newName) {
        patch.title = newName;
        changed = true;
      }

      if ((record.parts || []).some((part) => part.forJob && normalizeJob(part.forJob) === wanted && part.forJob !== newName)) {
        patch.parts = record.parts.map((part) =>
          part.forJob && normalizeJob(part.forJob) === wanted ? { ...part, forJob: newName } : part
        );
        changed = true;
      }

      if (!changed) continue;
      batch.update(ref, patch);
      touchedThisVehicle = true;
      recordsTouched += 1;
    }

    if (touchedThisVehicle) {
      await batch.commit();
      touchedVehicleIds.push(vehicle.id);
    }
  }

  return { vehicles: touchedVehicleIds.length, records: recordsTouched, vehicleIds: touchedVehicleIds };
}

// ---------------------------------------------------------------------------
// What's coming up
//
// The part of the dashboard that looks across the whole garage: everything due
// in the next six months or year, whether it was booked in or is simply what a
// vehicle's schedule implies next -- plus a straight read of the shelf itself,
// so a Saturday job doesn't stall on a part nobody bought. The two are
// independent: a part comes off the shelf the moment it's assigned to any
// job, so the buy list doesn't need to know what's due or when -- see
// shelfShortages.
//
// It's the one thing on this screen that can't be answered from the vehicle
// documents alone -- it needs every vehicle's schedule, services and fill-ups --
// so it's read after the vehicle list has already been asked for rather than
// ahead of it, and the list paints without waiting on it.
//
// Read once when the dashboard opens rather than watched live: navigating away
// and back reads it again, which is as fresh as this needs to be.
// ---------------------------------------------------------------------------

function mountComingUp(vehiclesPromise) {
  // Kept here rather than in the DOM so a redraw doesn't fold what's open.
  const state = {
    page: $app,
    vehicles: [],
    parts: [],
    serviceNames: [],
    loaded: false,
    // Whether "When you get a chance" is unfolded.
    showLater: false,
    // The Service page's vehicle chips: null is every vehicle.
    serviceVehicle: null,
  };

  // Everything on this screen that starts or moves a service or fill-up
  // ends by reading the garage again, so the lists show what just changed.
  const refresh = async () => {
    Object.assign(state, await loadGarage(null, { lean: true }), { loaded: true });
    renderComingUp(state);
    renderOpenServices(state);
  };
  // That waits for the server to confirm each step, which on a weak signal is
  // a while and on a dead one never. A change made here shows up in a live
  // query straight away, so the plans follow one of those as well.
  const followPlans = () => {
    const plansOf = (services) => services.filter((service) => service.status !== "done");
    const signature = (services) =>
      JSON.stringify(
        plansOf(services)
          .map((s) => [s.id, s.title, !!s.committed, s.dueOn || null, s.dueOdometerMiles ?? null, s.shop || null, s.partsFrom || null, s.partsNeeded || []])
          .sort((a, b) => String(a[0]).localeCompare(String(b[0])))
      );
    let first = true;
    onSnapshot(
      bookedServices(),
      (snap) => {
        // The first can be an incomplete local copy, from before the server
        // has answered; the page already has what was just read.
        const early = first && snap.metadata?.fromCache;
        first = false;
        if (early) return;
        const booked = withVehicle(snap);
        let changed = false;
        for (const vehicle of state.vehicles) {
          const mine = booked.filter((service) => service.vehicleId === vehicle.id);
          if (signature(mine) === signature(vehicle.services || [])) continue;
          vehicle.services = [...(vehicle.services || []).filter((service) => service.status === "done"), ...mine];
          changed = true;
        }
        if (!changed) return;
        renderComingUp(state);
        renderOpenServices(state);
      },
      // Without it, the read after each change still does the job.
      (err) => console.info("Not following the plans live", err.message)
    );
  };
  const garageActions = new Set(["garage-service", "garage-fillup", "open-service", "schedule-open", "done-open", "plan-due", "schedule-day", "already-done", "add-rules"]);

  $app.addEventListener("click", (event) => {
    const target = event.target.closest("[data-act]");
    if (!target) return;
    if (target.dataset.act === "toggle-later") {
      state.showLater = !state.showLater;
      renderComingUp(state);
    } else if (target.dataset.act === "snooze") {
      event.stopPropagation();
      snoozeAttention(state, target.dataset.id);
    } else if (target.dataset.act === "toggle-not-due") {
      state.showNotDue = !state.showNotDue;
      renderOpenServices(state);
    } else if (target.dataset.act === "service-schedule") {
      openServiceSchedule(state).catch(reportActionFailure);
    } else if (target.dataset.act === "service-vehicle") {
      const id = target.dataset.id || null;
      state.serviceVehicle = state.serviceVehicle === id ? null : id;
      renderOpenServices(state);
    } else if (garageActions.has(target.dataset.act)) {
      // A button inside a tappable row acts for itself, not for the row.
      event.stopPropagation();
      Promise.resolve(handleGarageAction(target.dataset.act, target.dataset.id, state))
        .then((changed) => changed !== false && state.loaded && refresh())
        .catch(reportActionFailure);
    }
  });

  loadGarage(vehiclesPromise, { lean: true })
    .then((loaded) => {
      Object.assign(state, loaded, { loaded: true });
      renderComingUp(state);
      renderOpenServices(state);
      if (state.page.isConnected) followPlans();
      // The one-time move to counting what's physically on the shelf, if this
      // garage hasn't made it yet. It runs after the screen is drawn rather
      // than before: it's a server read on every visit (and a transaction per
      // part the first time), which on a weak connection kept Coming Up on
      // "Loading…" for as long as it took. The shelf is re-read and redrawn
      // only if a count actually changed.
      ensurePhysicalStock({ changed: true })
        .then(async (changed) => {
          if (!changed) return;
          const partSnap = await getDocs(collection(db, "parts"));
          state.parts = partSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
          renderComingUp(state);
          renderOpenServices(state);
        })
        .catch((err) => console.warn("Couldn't refresh the shelf after moving it to physical counts", err));
    })
    .catch((err) => {
      // A dashboard that can't plan is still a usable dashboard, so this says
      // so in place instead of taking over the screen with an error.
      const bodyEl = document.getElementById("coming-up-body") || document.getElementById("open-services-body");
      if (!state.page.isConnected || !bodyEl) return;
      bodyEl.innerHTML =
        `<p class="empty small">Couldn't work out what needs attention.<br /><span class="hint">${escapeHtml(err.message)}</span></p>`;
    });
}

// ---------------------------------------------------------------------------
// Counting what's physically on the shelf
//
// A part's `quantity` is what's physically on the shelf. Booking a job only
// sets its parts aside (see setAsideByPart); they come off the shelf when the
// job is done, and "free" is worked out as the shelf less what's set aside.
//
// Until this, booking a job took its parts off the shelf straight away, so a
// part's `quantity` was what was free. The move is made once per part and
// stamped `stockModel: 2`: what booked jobs had already taken (those marked
// `reserved`) goes back on, and any later visit finds the stamp and leaves
// the part alone.
// ---------------------------------------------------------------------------

const PHYSICAL_STOCK = 2;
const PHYSICAL_STOCK_WAIT_MS = 10000;
let physicalStockMove = null;
let physicalStockDone = false;

// Resolves to whether every part now counts what's on the shelf. With
// `changed: true`, to whether this call changed any count instead. Safe to
// call anywhere, as often as wanted: the work happens once per page.
async function ensurePhysicalStock({ changed = false } = {}) {
  if (isMember(userId())) return !changed;
  if (!physicalStockMove) {
    physicalStockMove = movePartsToPhysicalStock()
      .catch((err) => {
        // A read that failed (offline with nothing cached, say). Tried again on
        // the next call; until then, see takenFor.
        console.warn("Couldn't move the shelf to counting what's physically there yet", err);
        physicalStockMove = null;
        return { done: false, changed: false };
      })
      .then((result) => {
        physicalStockDone = result.done;
        return result;
      });
  }
  // A save waits on this, so it can't wait for ever: a transaction that
  // never answers (a stalled connection, or Safari's local database wedged)
  // would otherwise hang every save behind it. Past the limit it's treated
  // as not done yet -- the same as offline -- while the move carries on.
  const result = await Promise.race([
    physicalStockMove,
    new Promise((resolve) => setTimeout(() => resolve(null), PHYSICAL_STOCK_WAIT_MS)),
  ]);
  if (!result) {
    console.warn("The shelf's move to physical counting is taking too long; carrying on without it for now");
    return false;
  }
  return changed ? result.changed : result.done;
}

async function movePartsToPhysicalStock() {
  const partSnap = await getDocs(collection(db, "parts"));
  const pending = partSnap.docs.filter((d) => !(Number(d.data().stockModel) >= PHYSICAL_STOCK));
  if (!pending.length) return { done: true, changed: false };
  const taken = legacyReservedByPart(await getBookedServices());
  // Plain updates, not transactions: a transaction needs the server to
  // answer, and on an iPad one left waiting stalled the whole page with it.
  // An update lands in the local copy at once and goes to the server when it
  // can, so the move is made the moment this runs, signal or not. The give-
  // back is an increment, so it can't overwrite a count another device moved
  // meanwhile, and the stamp means a later visit -- this device's or any
  // other that has seen it -- leaves the part alone. They aren't waited on:
  // the local copy already has them, which is all the counts here go by.
  let changed = false;
  for (const partDoc of pending) {
    const back = taken.get(partDoc.id) || 0;
    if (back) changed = true;
    const patch = back ? { quantity: increment(back), stockModel: PHYSICAL_STOCK } : { stockModel: PHYSICAL_STOCK };
    updateDoc(doc(db, "parts", partDoc.id), patch).catch((err) => console.warn("Couldn't move a part to physical counting", err));
  }
  return { done: true, changed };
}

// What a record has taken off the shelf, as far as moving the shelf for it
// goes: a finished job's parts. A booked job has taken nothing -- unless the
// shelf hasn't made the move to physical counting yet (its first read still under way, say), when a
// job booked the old way (`reserved`) still had its parts taken at booking.
function takenFor(record) {
  if (!record) return [];
  if (record.status === "done") return consumedBy(record);
  // A scheduled job (committed, with a date) has taken its parts out.
  if (isCommitted(record)) return committedFor(record);
  // A planned one hasn't -- unless it was booked the old way and the shelf
  // hasn't made its move yet.
  return !physicalStockDone && record.reserved ? neededBy(record) : [];
}

// What booked jobs have set aside, on a vehicle's own page: its own jobs,
// live, plus every other vehicle's, read once when the page opens.
function vehicleSetAside(state) {
  return setAsideByPart([...(state.otherBooked || []), ...(state.services || [])]);
}

// The shelf as a service sheet's parts picker sees it, for the records being
// edited: `onShelf` is what's in the inventory plus whatever these records
// have already taken out (a scheduled job's parts, a finished one's), which
// is what scheduling them can draw on; `free` is that less what other planned
// jobs mean to use, which is what the picker shows.
function partsCatalogue(state, ...records) {
  const planned = vehicleSetAside(state);
  const ownTaken = new Map();
  const ownPlanned = new Map();
  const add = (map, list) => {
    for (const used of list) if (used.partId) map.set(used.partId, (map.get(used.partId) || 0) + (Number(used.quantity) || 0));
  };
  for (const record of records) {
    add(ownTaken, takenFor(record));
    if (record && !isCommitted(record) && record.status !== "done") add(ownPlanned, neededBy(record));
  }
  return (state.parts || []).map((part) => {
    const onShelf = (Number(part.quantity) || 0) + (ownTaken.get(part.id) || 0);
    const plannedByOthers = Math.max(0, (planned.get(part.id) || 0) - (ownPlanned.get(part.id) || 0));
    return { ...part, onShelf, free: onShelf - plannedByOthers };
  });
}

// Scheduling a job takes its parts out of the inventory, so it needs them all
// on the shelf. Returns what's short, as "0W-20 oil (need 5 qt, have 3)".
function shortForScheduling(catalogue, partsNeeded) {
  const need = new Map();
  for (const used of partsNeeded || []) {
    if (used && used.partId) need.set(used.partId, (need.get(used.partId) || 0) + (Number(used.quantity) || 0));
  }
  const short = [];
  for (const [partId, wanted] of need) {
    const part = catalogue.find((candidate) => candidate.id === partId);
    if (!part || partKind(part) === "tool") continue;
    if (wanted > part.onShelf + 1e-9) {
      short.push(`${part.name} (need ${roundQty(wanted)} ${part.unit || "each"}, have ${roundQty(part.onShelf)})`);
    }
  }
  return short;
}

// Everything the coming-up section needs, in one pass. `vehiclesPromise`,
// when given, is the garage screen's own vehicle-list read -- already
// underway for the cards above this section -- so Coming Up rides along on
// that instead of reading the whole vehicles collection a second time. The
// Service names page has no such read of its own, so it's left to fetch one.
//
// services/schedule/fillups are read as three collection-group queries --
// one each, covering every vehicle in the garage at once -- rather than
// fanned out three-per-vehicle. That's the difference between a garage of 20
// cars costing roughly 60 reads or 3 every time this section loads. Grouping
// the results back by vehicle relies on nothing but each doc's own path,
// which names its parent: any "vehicles/{id}/services" doc's second segment
// is its vehicle's id, whichever vehicle that happens to be.
//
// The tradeoff against the old per-vehicle fan-out: a failure now isolates
// to one whole COLLECTION across the garage (fillups denied for everyone)
// rather than to one VEHICLE (fillups denied for just that one) -- coarser,
// but the realistic failure this guards against is a rule that hasn't been
// (re)published, which was never going to discriminate between two vehicles
// reading the same collection anyway. The three collection-group reads are
// still independent of each other: one failing still leaves the other two.
//
// `lean` (the garage screen's own look-ahead) reads much less once every
// vehicle's summary is current: each one already carries its odometer, how
// far it's driven a day and when each job was last done, so all that's left
// to read is the jobs still booked and the schedules. A vehicle whose summary
// is older than this version of the app -- refreshed on this same visit by
// refreshStaleSummaries -- makes this visit read everything, as it always did.
async function loadGarage(vehiclesPromise = null, { lean = false } = {}) {
  if (lean) {
    const vehicleDocs = await (vehiclesPromise ||
      getDocs(collection(db, "vehicles")).then((snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }))));
    if (vehicleDocs.every((vehicle) => vehicle.statsVersion === STATS_VERSION)) return loadGarageFromSummaries(vehicleDocs);
    vehiclesPromise = Promise.resolve(vehicleDocs);
  }
  const [vehicleDocs, partSnap, servicesSnap, scheduleSnap, fillupsSnap] = await Promise.all([
    vehiclesPromise ||
      getDocs(collection(db, "vehicles")).then((snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() }))),
    getDocs(collection(db, "parts")),
    getDocs(collectionGroup(db, "services")).catch((err) => {
      console.warn("Couldn't read services across the garage", err);
      return { docs: [] };
    }),
    getDocs(collectionGroup(db, "schedule")).catch((err) => {
      console.warn("Couldn't read schedules across the garage", err);
      return { docs: [] };
    }),
    getDocs(collectionGroup(db, "fillups")).catch((err) => {
      console.warn("Couldn't read fill-ups across the garage", err);
      return { docs: [] };
    }),
  ]);
  // Service names are a nicety here -- favorites and vehicle scoping for the
  // suggestion dropdowns -- not something Coming Up itself reads. Caught on
  // its own so a garage whose published rules haven't caught up with this
  // repo's firestore.rules yet still gets a working Coming Up and Service
  // names page; it just offers plainer suggestions until they're republished.
  const nameSnap = await getDocs(collection(db, "serviceNames")).catch((err) => {
    console.warn("Couldn't read the service names list", err);
    return { docs: [] };
  });

  // A collection-group doc's own ref.path always has the vehicle id as its
  // second segment -- "vehicles/{id}/services/{docId}" (or, without the doc
  // id on some fakes, "vehicles/{id}/services") -- regardless of which of
  // those two shapes a given SDK or test fixture returns.
  const vehicleIdOf = (docSnap) => docSnap.ref.path.split("/")[1];
  const byVehicle = (snap) => {
    const map = new Map();
    for (const docSnap of snap.docs) {
      const id = vehicleIdOf(docSnap);
      if (!map.has(id)) map.set(id, []);
      map.get(id).push({ id: docSnap.id, ...docSnap.data() });
    }
    return map;
  };
  const servicesByVehicle = byVehicle(servicesSnap);
  const scheduleByVehicle = byVehicle(scheduleSnap);
  const fillupsByVehicle = byVehicle(fillupsSnap);

  const vehicles = vehicleDocs.map((data) => {
    const id = data.id;
    const serviceList = servicesByVehicle.get(id) || [];
    const fillupList = fillupsByVehicle.get(id) || [];
    return {
      id,
      name: data.name,
      year: data.year ?? null,
      odometerMiles: currentOdometer(data, fillupList, serviceList),
      services: serviceList,
      schedule: scheduleByVehicle.get(id) || [],
      fillups: fillupList,
      ...historySummary(serviceList, fillupList),
      snoozed: data.snoozed || {},
    };
  });

  return {
    vehicles,
    parts: partSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    serviceNames: nameSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
  };
}

async function loadGarageFromSummaries(vehicleDocs) {
  const [partSnap, booked, scheduleSnap, nameSnap] = await Promise.all([
    getDocs(collection(db, "parts")),
    getBookedServices().catch((err) => {
      console.warn("Couldn't read services across the garage", err);
      return [];
    }),
    getDocs(collectionGroup(db, "schedule")).catch((err) => {
      console.warn("Couldn't read schedules across the garage", err);
      return { docs: [] };
    }),
    getDocs(collection(db, "serviceNames")).catch((err) => {
      console.warn("Couldn't read the service names list", err);
      return { docs: [] };
    }),
  ]);
  const group = (list) => {
    const map = new Map();
    for (const item of list) {
      if (!map.has(item.vehicleId)) map.set(item.vehicleId, []);
      map.get(item.vehicleId).push(item);
    }
    return map;
  };
  const bookedByVehicle = group(booked);
  const scheduleByVehicle = group(scheduleSnap.docs.map((d) => ({ id: d.id, vehicleId: d.ref.path.split("/")[1], ...d.data() })));

  return {
    vehicles: vehicleDocs.map((data) => ({
      id: data.id,
      name: data.name,
      year: data.year ?? null,
      odometerMiles: data.odometerMiles ?? null,
      milesPerDay: data.milesPerDay ?? null,
      lastDoneByJob: data.lastDoneByJob || {},
      usualShops: data.usualShops || {},
      frequentJobs: data.frequentJobs || [],
      mpgDrop: data.mpgDrop || null,
      usualFillGapDays: data.usualFillGapDays ?? null,
      lastFilledOn: data.lastFilledOn || null,
      snoozed: data.snoozed || {},
      services: bookedByVehicle.get(data.id) || [],
      schedule: scheduleByVehicle.get(data.id) || [],
      fillups: [],
    })),
    parts: partSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    serviceNames: nameSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
  };
}

// Every job still booked, across the garage, each with its vehicle's id. The
// same collection-group index the Parts page uses; without it, every service
// is read and the finished ones dropped, which is what this always did.
const bookedServices = () => query(collectionGroup(db, "services"), where("status", "==", "scheduled"));
const withVehicle = (snap) =>
  snap.docs.map((d) => ({ id: d.id, vehicleId: d.ref.path.split("/")[1], ...d.data() })).filter((s) => s.status !== "done");

async function getBookedServices() {
  try {
    return withVehicle(await getDocs(bookedServices()));
  } catch (err) {
    if (err?.code !== "failed-precondition") throw err;
    console.info("No collection-group index on services.status yet -- reading every service instead.", err.message);
    return withVehicle(await getDocs(collectionGroup(db, "services")));
  }
}

// ---------------------------------------------------------------------------
// Needs attention: what's worth doing next, in three groups
//
// stats.js decides what belongs here and how pressing it is; this words it.
// Each row opens the thing it's about, with what you'd do next as buttons
// under it. "Not now" puts one off for two weeks, on every device.
// ---------------------------------------------------------------------------

const SNOOZE_DAYS = 14;
const ATTENTION_GROUPS = ["Now", "Coming up", "When you get a chance"];

// The last count of what's due per vehicle, for the cards above: they redraw
// on their own whenever a vehicle changes.
let dueCounts = null;

function drawDueBadges() {
  if (!dueCounts) return;
  document.querySelectorAll("[data-due-for]").forEach((el) => {
    const { count = 0, overdue = false } = dueCounts.get(el.dataset.dueFor) || {};
    el.className = `due-badge ${count ? (overdue ? "overdue" : "soon") : "ok"}`;
    el.textContent = count ? `${count} due` : "✓ Nothing due";
  });
}

function renderComingUp(state) {
  const bodyEl = document.getElementById("coming-up-body");
  if (!bodyEl || !state.loaded || !state.page.isConnected) return;

  const setAside = setAsideByPart(state.vehicles.flatMap((vehicle) => vehicle.services || []));
  const items = attentionItems({
    vehicles: [...state.vehicles].sort(byVehicleName),
    parts: state.parts,
    serviceNames: state.serviceNames,
    setAside,
    today: new Date(),
  });
  state.attention = items;

  dueCounts = new Map();
  for (const item of items) {
    // Planning a job doesn't make it any less due.
    const late = item.overdue || item.status === "overdue" || item.type === "past";
    if (!late && item.type !== "due" && item.status !== "soon") continue;
    const entry = dueCounts.get(item.vehicleId) || { count: 0, overdue: false };
    dueCounts.set(item.vehicleId, { count: entry.count + 1, overdue: entry.overdue || late });
  }
  drawDueBadges();

  bodyEl.innerHTML = items.length
    ? ATTENTION_GROUPS.map((label, group) => {
        const mine = items.filter((item) => item.group === group);
        if (!mine.length) return "";
        const folded = group === 2 && !state.showLater;
        return `
          <div class="att-group" data-group="${group}">
            <div class="section-title row-title">${label}
              ${group === 2 ? `<button class="ghost small" data-act="toggle-later" aria-expanded="${!folded}">${folded ? `Show ${mine.length}` : "Hide"}</button>` : ""}
            </div>
            ${folded ? "" : `<div class="list">${mine.map((item) => attentionRowHtml(item, state)).join("")}</div>`}
          </div>`;
      }).join("")
    : `<p class="empty small">Nothing needs doing. Nice.</p>`;
}

// How an item reads: its title, the line under it, a tag, what tapping it
// does (an action or a link), and the buttons.
function attentionWording(item, state) {
  const id = item.vehicleId;
  const name = item.vehicleName;
  const of = (record) => `${id}|${record.id}`;
  const planned = (service) =>
    service.dueOn || service.dueOdometerMiles != null
      ? dueSummary(service, state.vehicles.find((vehicle) => vehicle.id === id)?.odometerMiles ?? null)
      : null;
  const join = (...bits) => bits.filter(Boolean).join(" · ");
  const list = (titles, max = 3) => titles.slice(0, max).join(", ") + (titles.length > max ? ` and ${titles.length - max} more` : "");
  switch (item.type) {
    case "past":
      return {
        title: item.service.title,
        sub: `${name} · was scheduled for ${formatISO(item.service.dueOn, { withYear: "auto" })}. Mark it done?`,
        tag: ["overdue", "Past date"],
        act: ["open-service", of(item.service)],
        buttons: [["done-open", of(item.service), "Mark done…"]],
      };
    case "booked": {
      const { service } = item;
      const days = service.dueOn ? relativeDayLabel(service.dueOn) : null;
      return {
        title: service.title,
        sub: join(
          name,
          service.dueOn ? `${formatISO(service.dueOn, { withYear: "auto" })} (${days})` : null,
          service.partsFrom === "shop" ? "the shop supplies the parts" : neededBy(service).length ? "parts ready ✓" : null
        ),
        tag: ["scheduled", "Scheduled"],
        act: ["open-service", of(service)],
        buttons: [["done-open", of(service), "Mark done…"]],
      };
    }
    case "short":
      return {
        title: item.service.title,
        sub: `${name} · can't schedule yet: needs ${item.short
          .map(({ part, short }) => `${roundQty(short)} ${unitText(short, part.unit) === "each" ? "" : `${unitText(short, part.unit)} `}${part.name}${part.vendor ? ` (${part.vendor})` : ""}`)
          .join(", ")}`,
        tag: ["soon", "Needs parts"],
        act: ["open-service", of(item.service)],
        // The day sheet has Bought on whatever's short.
        buttons: [["schedule-open", of(item.service), "Bought / Schedule…"]],
      };
    case "ready":
      return {
        title: item.service.title,
        sub: join(name, "planned, ready to schedule", planned(item.service)),
        tag: item.status === "overdue" ? ["overdue", "Overdue"] : item.status === "soon" ? ["soon", "Due soon"] : ["scheduled", "Planned"],
        act: ["open-service", of(item.service)],
        buttons: [["schedule-open", of(item.service), "Schedule…"]],
      };
    case "due": {
      const { row } = item;
      const estimate = row.projected && row.on ? ` · about ${relativeDayLabel(row.on)}` : "";
      return {
        title: row.title,
        sub: `${name} · ${dueSummary(row, state.vehicles.find((vehicle) => vehicle.id === id)?.odometerMiles ?? null)}${estimate}`,
        tag: item.overdue ? ["overdue", "Overdue"] : ["soon", "Due soon"],
        act: ["plan-due", of(row)],
        chips: [
          ...(item.shop ? [["shop", `Usually done at ${item.shop} · they supply the parts`]] : []),
          ...item.parts.map(({ part, need }) => {
            const have = Number(part.quantity) || 0;
            const ok = have > 0 && have >= need - 1e-9;
            const label = partLabel(part, state.parts);
            return [ok ? "ok" : "no", `${ok ? "✓" : "✗"} ${label} · ${have > 0 ? `${formatQuantity(part)}${ok ? "" : `, needs ${roundQty(need)}`}` : "none on the shelf"}`];
          }),
          ...(item.noFilter ? [["no", "✗ Oil filter · none set for this vehicle"]] : []),
        ],
        buttons: [["plan-due", of(row), "Plan"], ["already-done", of(row), "Already done"]],
      };
    }
    case "mpg":
      return {
        title: `${name}: gas mileage is down ${item.percent}%`,
        sub: `Last 3 tanks ${formatMpg(item.now)} MPG, usually ${formatMpg(item.usual)}. Check the tire pressure.`,
        tag: ["soon", "MPG"],
        href: `?vehicle=${id}`,
      };
    case "gas":
      return {
        title: `No fill-up logged for ${name}`,
        sub: `${item.since} days since the last one. You usually log one every ${item.usual}.`,
        tag: ["scheduled", "Gas"],
        act: ["garage-fillup", id],
        buttons: [["garage-fillup", id, "Log fill-up"]],
      };
    case "shop":
      return {
        title: item.store ? `Shopping · ${item.store}` : "Shopping · no store set",
        sub: list(
          item.needs.map((need) => {
            const part = state.parts.find((candidate) => candidate.id === need.partId);
            return `${packsFor(part, need.short || 1).text} ${partLabel(part, state.parts)}`;
          }),
          4
        ),
        tag: ["soon", "Low"],
        href: `?parts&low${item.store ? `&store=${encodeURIComponent(item.store)}` : ""}`,
      };
    case "unscheduled":
      return {
        title: `${item.jobs.length} job${item.jobs.length === 1 ? "" : "s"} you do often ${item.jobs.length === 1 ? "isn't" : "aren't"} on ${name}'s schedule`,
        sub: `${list(item.jobs.map((job) => `${job.title} (${job.count}×)`))}. No reminders come up for ${item.jobs.length === 1 ? "it" : "them"}.`,
        tag: ["scheduled", "Info"],
        act: ["add-rules", id],
        buttons: [["add-rules", id, "Add to schedule…"]],
      };
    case "missing":
      return {
        title: `${name} has no ${item.kind} set`,
        sub: `Tick ${name} under Fits on the ${item.kind} it takes.`,
        tag: ["scheduled", "Info"],
        href: `?parts&q=${encodeURIComponent(item.kind)}`,
      };
    default:
      return {
        title: `${item.titles.length} schedule item${item.titles.length === 1 ? "" : "s"} never logged for ${name}`,
        sub: `${list(item.titles)}. When ${item.titles.length === 1 ? "was it" : "were they"} last done?`,
        tag: ["scheduled", "Info"],
        href: `?vehicle=${id}&schedule`,
      };
  }
}

function attentionRowHtml(item, state) {
  const { title, sub, tag, act, href, chips = [], buttons = [] } = attentionWording(item, state);
  const attrs = ([action, id]) => `data-act="${action}" data-id="${escapeHtml(id)}"`;
  const inner = `
    <span class="row-main">
      <span class="row-title-text">${escapeHtml(title)}</span>
      <span class="row-meta">${escapeHtml(sub)}</span>
    </span>
    <span class="badge ${tag[0]}">${escapeHtml(tag[1])}</span>`;
  const snoozeId = item.key ? `${item.vehicleId || ""}|${item.key}` : null;
  return `
    <div class="att-item" data-type="${item.type}">
      ${href ? `<a class="att-row" href="${escapeHtml(href)}">${inner}</a>` : `<button class="att-row" ${attrs(act)}>${inner}</button>`}
      ${chips.length ? `<div class="att-chips">${chips.map(([kind, text]) => `<span class="${kind}">${escapeHtml(text)}</span>`).join("")}</div>` : ""}
      ${
        buttons.length || snoozeId
          ? `<div class="att-actions">
              ${buttons.map(([action, id, label]) => `<button class="secondary small" ${attrs([action, id])}>${escapeHtml(label)}</button>`).join("")}
              ${snoozeId ? `<button class="ghost small" ${attrs(["snooze", snoozeId])}>Not now</button>` : ""}
            </div>`
          : ""
      }
    </div>`;
}

// Puts one item off. A vehicle's is kept on the vehicle, a store's on each of
// the parts it was listing -- so another part running low there still shows.
// Drawn first and written after, so it doesn't wait on a weak connection.
function snoozeAttention(state, snoozeId) {
  const cut = snoozeId.indexOf("|");
  const vehicleId = snoozeId.slice(0, cut);
  const key = snoozeId.slice(cut + 1);
  const today = todayISO();
  const until = addDaysISO(today, SNOOZE_DAYS);
  const vehicle = state.vehicles.find((candidate) => candidate.id === vehicleId);
  const partIds = vehicle ? [] : (state.attention.find((item) => item.key === key)?.needs || []).map((need) => need.partId);
  const apply = (date) => {
    const writes = [];
    if (vehicle) {
      // Whatever has already run out goes at the same time.
      vehicle.snoozed = Object.fromEntries(Object.entries({ ...vehicle.snoozed, [key]: date }).filter(([, on]) => on && on > today));
      writes.push(updateDoc(doc(db, "vehicles", vehicle.id), { snoozed: vehicle.snoozed }));
    }
    for (const part of state.parts.filter((candidate) => partIds.includes(candidate.id))) {
      part.shopSnoozedUntil = date;
      writes.push(updateDoc(doc(db, "parts", part.id), { shopSnoozedUntil: date }));
    }
    renderComingUp(state);
    Promise.all(writes).catch(reportActionFailure);
  };
  apply(until);
  showToast("Put off for 2 weeks", { action: "Undo", onAction: () => apply(null) });
}

// Jobs a vehicle's history shows being done regularly, offered as schedule
// entries with how often they've actually been done -- to tick and adjust.
async function openAddRulesForm(vehicle) {
  const jobs = jobsToSchedule(vehicle).slice(0, 8);
  if (!jobs.length) return false;
  const values = await openFormModal({
    title: "Add to schedule",
    hint: `${vehicle.name} · how often each has actually been done, rounded. Whichever comes first is what counts.`,
    fields: jobs.flatMap((job, i) => [
      { name: `on${i}`, label: `${job.title} (${job.count}×)`, type: "checkbox", value: true },
      { name: `miles${i}`, label: "Every (mi)", type: "number", inputmode: "numeric", min: 0, half: true, value: job.everyMiles != null ? String(job.everyMiles) : "" },
      { name: `months${i}`, label: "…or every (months)", type: "number", inputmode: "numeric", min: 0, half: true, value: job.everyMonths != null ? String(job.everyMonths) : "" },
    ]),
    submitLabel: "Add to schedule",
    validate: (v) => {
      const picked = jobs.filter((_job, i) => v[`on${i}`]);
      if (!picked.length) return "Tick at least one job.";
      const bare = jobs.find((_job, i) => v[`on${i}`] && !(Number(v[`miles${i}`]) > 0) && !(Number(v[`months${i}`]) > 0));
      return bare ? `Give ${bare.title} a mileage, a number of months, or both.` : null;
    },
  });
  if (!values) return false;
  const picked = jobs
    .map((job, i) => ({ job, on: values[`on${i}`], miles: Number(values[`miles${i}`]), months: Number(values[`months${i}`]) }))
    .filter((entry) => entry.on);
  for (const { job, miles, months } of picked) {
    await addDoc(collection(db, "vehicles", vehicle.id, "schedule"), {
      title: job.title,
      everyMiles: miles > 0 ? Math.round(miles) : null,
      everyMonths: months > 0 ? Math.round(months) : null,
      partsNeeded: [],
      createdAt: serverTimestamp(),
    });
  }
  showToast(picked.length === 1 ? `${picked[0].job.title} is on the schedule` : `${picked.length} jobs are on the schedule`);
  return true;
}

// ---------------------------------------------------------------------------
// The garage as home base
//
// Services and fill-ups start here: + Service and + Fill-up ask which vehicle,
// then open the same sheets the vehicle page always used, on that vehicle's
// data read fresh for the purpose. Everything planned or scheduled across the
// garage is listed here too, with what moves it on: Schedule for a planned
// one, Mark done for either.
// ---------------------------------------------------------------------------

// What a service or fill-up sheet needs of one vehicle, read once: the same
// shape the vehicle page keeps live.
const loadVehicleWorkspace = (id) => whileOpening(readVehicleWorkspace(id));

async function readVehicleWorkspace(id) {
  const [vehicleSnap, fillupSnap, serviceSnap, partSnap, nameSnap, booked] = await Promise.all([
    getDocSoon(doc(db, "vehicles", id)),
    getDocsSoon(collection(db, "vehicles", id, "fillups")),
    getDocsSoon(collection(db, "vehicles", id, "services")),
    getDocsSoon(collection(db, "parts")),
    // Only niceties, so an empty answer from the copy will do for these.
    orOwnCopy(getDocs(collection(db, "serviceNames")), () => getDocsFromCache(collection(db, "serviceNames")), () => false).catch(() => ({ docs: [] })),
    orOwnCopy(getBookedServices(), async () => withVehicle(await getDocsFromCache(bookedServices())), () => false).catch(() => []),
  ]);
  if (!vehicleSnap.exists()) throw new Error("That vehicle doesn't exist any more.");
  const parts = partSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  parts.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
  const workspace = {
    id,
    vehicle: { id, ...vehicleSnap.data() },
    fillups: fillupSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    services: serviceSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    parts,
    serviceNames: nameSnap.docs.map((d) => ({ id: d.id, ...d.data() })),
    otherBooked: booked.filter((service) => service.vehicleId !== id),
  };
  workspace.odometerMiles = currentOdometer(workspace.vehicle, workspace.fillups, workspace.services);
  return workspace;
}

// Which vehicle, for something started from the garage. With only one,
// there's nothing to ask.
async function pickVehicle(state, title) {
  const vehicles = [...(state.vehicles || [])].sort(byVehicleName);
  if (!vehicles.length) {
    await openAlertModal("Add a vehicle first — More → + Add a vehicle.");
    return null;
  }
  if (vehicles.length === 1) return vehicles[0].id;
  return openPickerModal({ title, options: vehicles.map((vehicle) => ({ value: vehicle.id, label: vehicle.name })) });
}

// Returns false when nothing was started, so the garage needn't re-read.
async function handleGarageAction(action, id, state) {
  await garageReady(state);
  // A tap can land just before the pop-up it opened covers the button.
  if (document.querySelector(".overlay")) return false;
  if (action === "garage-fillup") {
    // A vehicle card's own fuel button says which; anywhere else asks.
    const vehicleId = id || (await pickVehicle(state, "Log a fill-up for…"));
    if (!vehicleId) return false;
    const ws = await loadVehicleWorkspace(vehicleId);
    return openFillupForm(ws, null);
  }
  if (action === "garage-service") {
    const vehicleId = await pickVehicle(state, "A service for…");
    if (!vehicleId) return false;
    const ws = await loadVehicleWorkspace(vehicleId);
    const open = ws.services.filter((service) => service.status !== "done");
    const choice = await openPickerModal({
      title: ws.vehicle.name,
      options: [
        { value: "plan", label: "📋 Plan or schedule a service" },
        { value: "done", label: "✅ Log a service already done" },
        ...(open.length > 1 && !isMember(userId()) ? [{ value: "visit", label: "🧰 Log planned jobs as one visit" }] : []),
      ],
    });
    if (choice === "plan") return openScheduleServiceForm(ws, null, ws.odometerMiles);
    if (choice === "done") return openCompletedServiceForm(ws, null, ws.odometerMiles);
    if (choice === "visit") {
      return openCompletedServiceForm(ws, null, ws.odometerMiles, {
        folding: openServices(ws.services, { odometerMiles: ws.odometerMiles, today: new Date(), parts: ws.parts }),
      });
    }
    return false;
  }

  if (action === "schedule-day") {
    // Whichever vehicle has plans -- the one picked on the Service page if
    // it has, or asked when more than one does.
    const withPlans = state.vehicles.filter((vehicle) => (vehicle.services || []).some(isPlanned));
    if (!withPlans.length) {
      await openAlertModal("Nothing's planned yet. Plan a job first, then pick a day for it here.");
      return false;
    }
    const vehicleId =
      (id && withPlans.some((vehicle) => vehicle.id === id) && id) ||
      (withPlans.length === 1
        ? withPlans[0].id
        : await openPickerModal({
            title: "Schedule a day for…",
            options: [...withPlans].sort(byVehicleName).map((vehicle) => ({ value: vehicle.id, label: vehicle.name })),
          }));
    if (!vehicleId) return false;
    return openScheduleDaySheet(await loadVehicleWorkspace(vehicleId), []);
  }

  if (action === "add-rules") {
    const vehicle = state.vehicles.find((candidate) => candidate.id === id);
    return vehicle ? openAddRulesForm(vehicle) : false;
  }

  const [vehicleId, recordId] = String(id || "").split("|");
  const ws = await loadVehicleWorkspace(vehicleId);
  if (action === "plan-due" || action === "already-done") {
    const entry = (state.vehicles.find((vehicle) => vehicle.id === vehicleId)?.schedule || []).find((e) => e.id === recordId);
    const { overdue, soon, later } = upcomingWork(state.vehicles, { today: new Date() });
    const row = [...overdue, ...soon, ...later].find((candidate) => candidate.vehicleId === vehicleId && candidate.id === recordId);
    if (!entry) return false;
    // Usually done at a shop: it goes on with that shop, which brings its own
    // parts. Otherwise its usual parts: the vehicle's own schedule entry's, or
    // else the job name's saved kit.
    const shop = historySummary(ws.services, []).usualShops[normalizeJob(entry.title)] || null;
    const partsNeeded = shop
      ? []
      : asList(entry.partsNeeded).length
        ? entry.partsNeeded
        : defaultPartsFor(ws.serviceNames, entry.title, vehicleId) || [];
    if (action === "already-done") {
      return finishJobs(ws, { preset: { title: entry.title, shop, partsNeeded } });
    }
    const booked = await bookScheduleEntry(
      vehicleId,
      { ...entry, dueOn: row?.dueOn ?? null, dueOdometerMiles: row?.dueOdometerMiles ?? null },
      ws.services,
      { partsNeeded, shop }
    );
    // Nothing says what it takes: straight on to its sheet, to add the parts.
    if (booked && !shop && !partsNeeded.length && !/^\s*(check|inspect)/i.test(entry.title)) {
      await openScheduleServiceForm({ ...ws, services: [...ws.services, booked] }, booked, ws.odometerMiles);
    }
    return booked;
  }
  const service = ws.services.find((candidate) => candidate.id === recordId);
  if (!service) return false;
  if (action === "done-open") return finishService(ws, service);
  if (action === "schedule-open") return openScheduleDaySheet(ws, [service.id]);
  return service.status === "done"
    ? openCompletedServiceForm(ws, service, ws.odometerMiles)
    : openScheduleServiceForm(ws, service, ws.odometerMiles);
}

// The garage's own read has to have landed before a vehicle can be picked.
function garageReady(state) {
  if (state.loaded) return Promise.resolve();
  return whileOpening(
    new Promise((resolve) => {
      const look = () => {
        if (state.loaded) resolve();
        else if (state.page.isConnected) setTimeout(look, 50);
      };
      look();
    })
  );
}

// The schedule belongs to one vehicle: the one picked on the page, the only
// one there is, or asked.
async function openServiceSchedule(state) {
  await garageReady(state);
  const vehicleId = state.serviceVehicle || (await pickVehicle(state, "Service schedule for…"));
  if (vehicleId) goTo(`?vehicle=${encodeURIComponent(vehicleId)}&schedule&from=service`);
}

// Everything planned or scheduled across the garage: scheduled first, soonest
// first, then planned. Each row opens its sheet; the buttons move it on.
function renderOpenServices(state) {
  const bodyEl = document.getElementById("open-services-body");
  if (!bodyEl || !state.loaded || !state.page.isConnected) return;
  const vehicles = [...state.vehicles].sort(byVehicleName);
  if (state.serviceVehicle && !vehicles.some((vehicle) => vehicle.id === state.serviceVehicle)) state.serviceVehicle = null;
  const shown = (vehicleId) => !state.serviceVehicle || state.serviceVehicle === vehicleId;

  const chipsEl = document.getElementById("service-vehicles");
  if (chipsEl) {
    chipsEl.hidden = vehicles.length < 2;
    chipsEl.innerHTML = [{ id: "", name: "All" }, ...vehicles]
      .map(
        (vehicle) => `<button class="chip" data-act="service-vehicle" data-id="${escapeHtml(vehicle.id)}"
          aria-pressed="${(state.serviceVehicle || "") === vehicle.id}">${escapeHtml(vehicle.name)}</button>`
      )
      .join("");
  }
  renderDueList(state, shown);

  const rows = vehicles.flatMap((vehicle) =>
    (vehicle.services || [])
      .filter((service) => service.status !== "done")
      .map((service) => ({ service, vehicle }))
  ).filter(({ vehicle }) => shown(vehicle.id));
  if (!vehicles.length) {
    bodyEl.innerHTML = `<p class="empty small">No vehicles yet. <a href="?new">Add one</a> to start.</p>`;
    return;
  }
  if (!rows.length) {
    bodyEl.innerHTML = `<div class="section-title">Planned</div>
      <p class="empty small">Nothing planned. <strong>+ New service</strong> plans one, or
      <strong>Plan</strong> on anything due below.</p>`;
    return;
  }
  const scheduled = rows
    .filter(({ service }) => isCommitted(service))
    .sort((a, b) => String(a.service.dueOn || "").localeCompare(String(b.service.dueOn || "")));
  const planned = rows
    .filter(({ service }) => !isCommitted(service))
    .sort((a, b) => byVehicleName(a.vehicle, b.vehicle) || String(a.service.title || "").localeCompare(String(b.service.title || "")));
  const rowHtml = ({ service, vehicle }) => {
    const key = escapeHtml(`${vehicle.id}|${service.id}`);
    const when = [
      service.dueOn ? formatISO(service.dueOn, { withYear: "auto" }) : null,
      service.dueOdometerMiles != null ? `at ${formatMiles(service.dueOdometerMiles)}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
    const needs = neededBy(service);
    return `
      <div class="row service-row open-service-row tappable" data-act="open-service" data-id="${key}">
        <div class="row-main">
          <span class="row-title-text">${escapeHtml(service.title || "Service")}</span>
          <span class="row-meta">${escapeHtml([vehicle.name, when].filter(Boolean).join(" · "))}</span>
          ${stageLineHtml(service)}
          ${needs.length ? `<span class="row-meta parts-line">Needs ${escapeHtml(partsSummary(needs))}</span>` : ""}
        </div>
        <div class="row-side">
          ${isCommitted(service) ? "" : `<button class="secondary small" data-act="schedule-open" data-id="${key}">Schedule</button>`}
          <button class="approve small" data-act="done-open" data-id="${key}">Mark done</button>
        </div>
      </div>`;
  };
  bodyEl.innerHTML =
    (scheduled.length ? `<div class="section-title">Scheduled</div><div class="list">${scheduled.map(rowHtml).join("")}</div>` : "") +
    (planned.length
      ? `<div class="section-title row-title">Planned
          <button class="secondary small" data-act="schedule-day" data-id="${escapeHtml(state.serviceVehicle || "")}">Schedule a day</button>
        </div><div class="list">${planned.map(rowHtml).join("")}</div>`
      : "");
}

// ---------------------------------------------------------------------------
// Schedule a day: one or more of a vehicle's plans, booked for the same day
//
// Booking takes each job's parts off the shelf (see takenFor), so the sheet
// adds up what the ticked jobs need against what's there, part by part, and
// won't book a day the shelf can't cover. A short part gets Bought, which
// logs the purchase and comes straight back here with the ticks kept.
// ---------------------------------------------------------------------------

const isPlanned = (service) => service.status !== "done" && !isCommitted(service);

async function openScheduleDaySheet(ws, preselect = []) {
  let picked = new Set(preselect);
  let on = "";
  for (;;) {
    const plans = ws.services.filter(isPlanned).sort((a, b) => String(a.title || "").localeCompare(String(b.title || "")));
    if (!plans.length) {
      await openAlertModal(`Nothing's planned for ${ws.vehicle.name}.`);
      return false;
    }
    const result = await scheduleDayModal(ws, plans, picked, on);
    if (!result) return false;
    ({ picked, on } = result);
    if (result.buy) {
      const part = ws.parts.find((candidate) => candidate.id === result.buy.partId);
      if (part && (await openPurchaseForm(part, ws, { quantity: result.buy.short }))) {
        const partSnap = await getDocs(collection(db, "parts"));
        ws.parts = partSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
      }
      continue;
    }

    const jobs = plans.filter((service) => picked.has(service.id));
    await ensurePhysicalStock();
    // Each job and then its parts, in that order, but none waiting for the
    // server to confirm the one before.
    await Promise.all(
      jobs.flatMap((service) => {
        const before = takenFor(service);
        const update = { committed: true, dueOn: on, reserved: false };
        return [
          updateDoc(doc(db, "vehicles", ws.id, "services", service.id), update),
          applyPartUsage(before, takenFor({ ...service, ...update }), { vehicleId: ws.id, title: service.title }),
        ];
      })
    );
    await recomputeSummary(ws.id);
    showToast(
      jobs.length > 1
        ? `${jobs.length} jobs scheduled for ${formatISO(on, { withYear: "auto" })}`
        : `${jobs[0].title} scheduled for ${formatISO(on, { withYear: "auto" })}`
    );
    return true;
  }
}

// What the ticked jobs take from the shelf, per part, against what's there.
function scheduleDayNeeds(ws, plans, picked) {
  const chosen = plans.filter((service) => picked.has(service.id));
  const catalogue = partsCatalogue(ws, ...chosen);
  const need = new Map();
  for (const service of chosen) {
    for (const used of plannedFor(service)) {
      const entry = need.get(used.partId) || { partId: used.partId, name: used.name, unit: used.unit, quantity: 0 };
      entry.quantity += Number(used.quantity) || 0;
      need.set(used.partId, entry);
    }
  }
  return [...need.values()]
    .map((entry) => {
      const part = catalogue.find((candidate) => candidate.id === entry.partId);
      if (!part || partKind(part) === "tool") return null;
      const have = roundQty(part.onShelf);
      return { ...entry, name: part.name || entry.name, unit: part.unit || entry.unit || "each", have, short: roundQty(Math.max(0, entry.quantity - part.onShelf)) };
    })
    .filter(Boolean);
}

function scheduleDayModal(ws, plans, picked, on) {
  return new Promise((resolve) => {
    const overlay = buildModal(
      `
        <h2>Schedule a day</h2>
        <p class="hint">${escapeHtml(ws.vehicle.name)} · the jobs you tick come off the plan list and their parts come off the shelf.</p>
        <div class="form-grid">
          <div class="field">
            <label for="field-scheduleOn">Day you'll do it</label>
            <input id="field-scheduleOn" type="date" value="${escapeHtml(on)}" />
          </div>
        </div>
        <div class="section-title">Plans to do that day</div>
        <div class="list check-list">
          ${plans
            .map((service) => {
              const parts = service.partsFrom === "shop" ? "The shop supplies the parts" : neededBy(service).length ? partsSummary(neededBy(service)) : "No parts";
              return `<label class="check-line">
                <input type="checkbox" data-plan="${escapeHtml(service.id)}" ${picked.has(service.id) ? "checked" : ""} />
                <span class="row-main">
                  <span class="row-title-text">${escapeHtml(service.title || "Service")}</span>
                  <span class="row-meta">${escapeHtml(parts)}</span>
                </span>
              </label>`;
            })
            .join("")}
        </div>
        <div id="schedule-needs"></div>
        <p class="form-error" id="form-error" hidden></p>
        <div class="modal-actions">
          <button class="secondary" id="form-cancel">Cancel</button>
          <button id="form-submit">Schedule</button>
        </div>
      `,
      { onDismiss: () => resolve(null) }
    );
    const dateEl = overlay.querySelector("#field-scheduleOn");
    const errorEl = overlay.querySelector("#form-error");
    const submitEl = overlay.querySelector("#form-submit");
    const current = () => ({
      picked: new Set([...overlay.querySelectorAll("[data-plan]:checked")].map((el) => el.dataset.plan)),
      on: dateEl.value,
    });
    const finish = (value) => {
      overlay.remove();
      resolve(value);
    };
    const draw = () => {
      const { picked: now } = current();
      const needs = scheduleDayNeeds(ws, plans, now);
      overlay.querySelector("#schedule-needs").innerHTML = needs.length
        ? `<div class="section-title">Parts that come off the shelf</div>
           <div class="list">${needs
             .map(
               (need) => `<div class="row need-row${need.short ? " short" : ""}">
                 <div class="row-main">
                   <span class="row-title-text">${escapeHtml(need.name)}</span>
                   <span class="row-meta">Need ${roundQty(need.quantity)} ${escapeHtml(need.unit)} · ${need.have} on the shelf${
                     need.short ? ` · <strong>short ${need.short}</strong>` : ""
                   }</span>
                 </div>
                 <div class="row-side">${
                   need.short
                     ? `<button class="secondary small" data-buy="${escapeHtml(need.partId)}" data-short="${need.short}">Bought</button>`
                     : `<span class="ok-mark" aria-label="On the shelf">✓</span>`
                 }</div>
               </div>`
             )
             .join("")}</div>`
        : "";
      submitEl.textContent = now.size > 1 ? `Schedule ${now.size} jobs` : "Schedule";
    };
    overlay.addEventListener("change", (event) => {
      if (event.target.matches("[data-plan]")) {
        errorEl.hidden = true;
        draw();
      }
    });
    overlay.addEventListener("click", (event) => {
      const buy = event.target.closest("[data-buy]");
      if (buy) finish({ ...current(), buy: { partId: buy.dataset.buy, short: Number(buy.dataset.short) } });
    });
    overlay.querySelector("#form-cancel").addEventListener("click", () => finish(null));
    submitEl.addEventListener("click", () => {
      const now = current();
      const short = scheduleDayNeeds(ws, plans, now.picked).filter((need) => need.short > 0);
      const error = !now.picked.size
        ? "Tick at least one plan."
        : !now.on
          ? "Pick the day you'll do it."
          : short.length
            ? `Not enough on the shelf: ${short.map((need) => need.name).join(", ")}. Tap Bought if you have it now, or untick that plan.`
            : null;
      if (error) {
        errorEl.textContent = error;
        errorEl.hidden = false;
        return;
      }
      finish(now);
    });
    draw();
  });
}

// Mark done. Other jobs booked for the same day on the same vehicle were most
// likely done on the same trip, so they come along as one visit -- a line
// taken off stays on the list. On its own, it's the job's own sheet.
function finishService(ws, service) {
  const sameDay =
    isCommitted(service) && service.dueOn
      ? ws.services.filter((other) => other.status !== "done" && isCommitted(other) && other.dueOn === service.dueOn)
      : [];
  if (sameDay.length > 1) {
    return finishJobs(ws, { records: [service, ...sameDay.filter((other) => other.id !== service.id)] });
  }
  return finishJobs(ws, { records: [service] });
}

const VISITS_FIRST = 5;

// A job that's been done either gets a record of its own or joins a visit
// already logged, so one trip doesn't end up as two records. `records` are
// planned or scheduled jobs; `preset` is one straight off the schedule.
async function finishJobs(ws, { records = null, preset = null }) {
  // Fitting it into a past visit is for whoever approves it.
  if (isMember(userId())) return openCompletedServiceForm(ws, preset ? null : records[0], ws.odometerMiles, preset ? { preset } : { completing: true });
  const visits = ws.services
    .filter((service) => service.status === "done")
    .sort((a, b) => String(b.servicedOn || "").localeCompare(String(a.servicedOn || "")));
  let choice = "new";
  if (visits.length) {
    choice = await openPickerModal({
      title: records?.length > 1 ? `Where do these ${records.length} jobs go?` : `Where does "${preset?.title || records[0].title}" go?`,
      moreLabel: `Show ${visits.length - VISITS_FIRST} older`,
      options: [
        { value: "new", label: "+ A new record" },
        ...visits.map((visit, index) => {
          const titles = serviceItems(visit).map((item) => item.title).filter(Boolean);
          return {
            value: visit.id,
            heading: index === 0 ? "Or add to a visit you've logged" : null,
            later: index >= VISITS_FIRST,
            label: [
              visit.servicedOn ? formatISO(visit.servicedOn, { withYear: true }) : "No date",
              visit.odometerMiles != null ? formatMiles(visit.odometerMiles) : null,
              visit.shop || null,
            ]
              .filter(Boolean)
              .join(" · "),
            detail: titles.slice(0, 4).join(", ") + (titles.length > 4 ? ` and ${titles.length - 4} more` : ""),
          };
        }),
      ],
    });
  }
  if (!choice) return false;
  if (choice !== "new") {
    const visit = visits.find((candidate) => candidate.id === choice);
    // A record says once where all its parts came from, so parts from the
    // shelf and parts a shop supplied can't share one without the shelf count
    // going wrong.
    const sources = new Set(
      [...(asList(visit.parts).length ? [visit] : []), ...(records || []).filter((record) => asList(record.partsNeeded).length)].map(
        (record) => record.partsFrom === "shop"
      )
    );
    if (sources.size > 1) {
      await openAlertModal(
        "Some of these parts came from your shelf and some were supplied by the shop, and one record can't hold both. Pick another visit, or log it as a new record."
      );
      return finishJobs(ws, { records, preset });
    }
    return openCompletedServiceForm(ws, visit, ws.odometerMiles, { attaching: { records: records || [], preset } });
  }
  if (preset) return openCompletedServiceForm(ws, null, ws.odometerMiles, { preset });
  return records.length > 1
    ? openCompletedServiceForm(ws, null, ws.odometerMiles, { folding: records })
    : openCompletedServiceForm(ws, records[0], ws.odometerMiles, { completing: true });
}

// What each vehicle's own schedule says is overdue or due soon and isn't
// planned yet -- one flat list, most pressing first, each with Plan.
function renderDueList(state, shown) {
  const section = document.getElementById("due-list");
  const bodyEl = document.getElementById("due-body");
  if (!section || !bodyEl) return;
  const { overdue, soon, later } = upcomingWork(state.vehicles, { today: new Date() });
  const odometerOf = new Map(state.vehicles.map((vehicle) => [vehicle.id, vehicle.odometerMiles ?? null]));
  const due = [...overdue, ...soon].filter((row) => row.source === "schedule" && shown(row.vehicleId));
  const notDue = later.filter((row) => shown(row.vehicleId));
  const rowHtml = (row) => {
    const odometer = odometerOf.get(row.vehicleId) ?? null;
    const isLater = row.status.key === "scheduled";
    // One never logged is only counted from the vehicle's model year. Called
    // overdue, that date is a guess, so it says what's known instead.
    const when = isLater
      ? escapeHtml(`${row.neverDone ? "never logged · " : ""}${dueSummary(row, odometer)}`)
      : row.neverDone
        ? "never logged"
        : `<span class="due-${row.status.key}">${escapeHtml(dueSummary(row, odometer))}</span>`;
    return `
        <div class="row plan-row">
          <div class="row-main">
            <span class="row-title-text">${escapeHtml(row.title)}</span>
            <span class="row-meta">${escapeHtml(row.vehicleName)} · ${when}</span>
          </div>
          <div class="row-side">
            <button class="${isLater ? "secondary" : "approve"} small" data-act="plan-due" data-id="${escapeHtml(`${row.vehicleId}|${row.id}`)}">Plan</button>
          </div>
        </div>`;
  };
  section.hidden = !state.vehicles.length;
  bodyEl.innerHTML =
    (due.length ? `<div class="list">${due.map(rowHtml).join("")}</div>` : `<p class="empty small">Nothing overdue or due soon.</p>`) +
    // Folded, so the jobs that can wait don't bury the ones that can't.
    (notDue.length
      ? `<div id="not-due">
          <div class="section-title row-title">Not due yet · ${notDue.length} job${notDue.length === 1 ? "" : "s"}
            <button class="ghost small" data-act="toggle-not-due" aria-expanded="${!!state.showNotDue}">${state.showNotDue ? "Hide" : "Show"}</button>
          </div>
          ${state.showNotDue ? `<div class="list">${notDue.map(rowHtml).join("")}</div>` : ""}
        </div>`
      : "");
}

// ---------------------------------------------------------------------------
// History: everything that's happened, across the garage, newest first
//
// Finished services, fill-ups and the shelf's own log, in one list by month.
// Read once when the page opens and again after an edit -- it's a record to
// look back over, not something that changes while you watch it.
// ---------------------------------------------------------------------------

const HISTORY_KINDS = [
  { key: "all", label: "All" },
  { key: "service", label: "Service" },
  { key: "fuel", label: "Fuel" },
  { key: "parts", label: "Parts" },
];
const HISTORY_PAGE = 60;

function renderHistoryView() {
  $app.innerHTML = `
    <div class="page-head"><h1>History</h1></div>
    <div id="history-vehicles" class="chip-row" hidden></div>
    <div id="history-kinds" class="chip-row"></div>
    <div id="history-body"><p class="loading">Loading…</p></div>
  `;
  const bodyEl = document.getElementById("history-body");
  const state = { vehicles: [], entries: [], vehicle: null, kind: "all", limit: HISTORY_PAGE, loaded: false };

  const load = async () => {
    const vehicleIdOf = (d) => d.ref.path.split("/")[1];
    const [vehicleSnap, serviceSnap, fillupSnap, stockSnap] = await Promise.all([
      getDocs(collection(db, "vehicles")),
      getDocs(collectionGroup(db, "services")),
      getDocs(collectionGroup(db, "fillups")),
      getDocs(collection(db, "purchases")).catch((err) => {
        console.warn("Couldn't read the parts log", err);
        return { docs: [] };
      }),
    ]);
    state.vehicles = vehicleSnap.docs.map((d) => ({ id: d.id, ...d.data() })).sort(byVehicleName);
    const nameOf = new Map(state.vehicles.map((vehicle) => [vehicle.id, vehicle.name]));
    const entries = [];
    for (const d of serviceSnap.docs) {
      const service = { id: d.id, ...d.data() };
      if (service.status !== "done") continue;
      entries.push({ kind: "service", on: service.servicedOn || "", vehicleId: vehicleIdOf(d), record: service });
    }
    for (const d of fillupSnap.docs) {
      const fillup = { id: d.id, ...d.data() };
      entries.push({ kind: "fuel", on: fillup.filledOn || "", vehicleId: vehicleIdOf(d), record: fillup });
    }
    for (const d of stockSnap.docs) {
      const entry = { id: d.id, ...d.data() };
      // A job's own parts already show on its service; the log's
      // set-aside-and-return steps would just repeat it.
      if (entry.kind === "job") continue;
      entries.push({ kind: "parts", on: entry.purchasedOn || "", vehicleId: entry.vehicleId || null, record: entry });
    }
    entries.sort((a, b) => b.on.localeCompare(a.on) || (b.record.loggedAt || 0) - (a.record.loggedAt || 0));
    state.entries = entries.map((entry) => ({ ...entry, vehicleName: nameOf.get(entry.vehicleId) || entry.record.vehicleName || "" }));
    state.loaded = true;
    if (bodyEl.isConnected) draw();
  };

  const draw = () => {
    const vehiclesEl = document.getElementById("history-vehicles");
    vehiclesEl.hidden = state.vehicles.length < 2;
    vehiclesEl.innerHTML = [{ id: "", name: "All vehicles" }, ...state.vehicles]
      .map(
        (vehicle) => `<button class="chip" data-act="history-vehicle" data-id="${escapeHtml(vehicle.id)}"
          aria-pressed="${(state.vehicle || "") === vehicle.id}">${escapeHtml(vehicle.name)}</button>`
      )
      .join("");
    document.getElementById("history-kinds").innerHTML = HISTORY_KINDS.map(
      (kind) => `<button class="chip" data-act="history-kind" data-id="${kind.key}"
        aria-pressed="${state.kind === kind.key}">${kind.label}</button>`
    ).join("");

    const shown = state.entries.filter(
      (entry) => (state.kind === "all" || entry.kind === state.kind) && (!state.vehicle || entry.vehicleId === state.vehicle)
    );
    if (!shown.length) {
      bodyEl.innerHTML = `<p class="empty">Nothing here yet.</p>`;
      return;
    }
    let month = null;
    let html = "";
    for (const entry of shown.slice(0, state.limit)) {
      const label = monthLabel(entry.on);
      if (label !== month) {
        html += `${month === null ? "" : "</div>"}<div class="section-title">${escapeHtml(label)}</div><div class="list">`;
        month = label;
      }
      html += historyRowHtml(entry);
    }
    html += "</div>";
    if (shown.length > state.limit) {
      html += `<div class="single-action"><button class="secondary" data-act="history-more">Show older (${shown.length - state.limit} more)</button></div>`;
    }
    bodyEl.innerHTML = html;
  };

  $app.addEventListener("click", (event) => {
    const target = event.target.closest("[data-act]");
    if (!target || !state.loaded) return;
    const { act, id } = target.dataset;
    if (act === "history-vehicle") {
      state.vehicle = state.vehicle === (id || null) ? null : id || null;
      state.limit = HISTORY_PAGE;
      draw();
    } else if (act === "history-kind") {
      state.kind = id;
      state.limit = HISTORY_PAGE;
      draw();
    } else if (act === "history-more") {
      state.limit += HISTORY_PAGE;
      draw();
    } else if (act === "history-service" || act === "history-fillup") {
      const [vehicleId, recordId] = String(id).split("|");
      openHistoryRecord(act, vehicleId, recordId)
        .then((changed) => changed !== false && load())
        .catch(reportActionFailure);
    }
  });

  load().catch((err) => {
    bodyEl.innerHTML = `<p class="empty">Couldn't load the history.<br /><span class="hint">${escapeHtml(err.message)}</span></p>`;
  });
}

function monthLabel(iso) {
  const date = isoToDate(iso);
  if (!date) return "No date";
  return date.toLocaleDateString(undefined, { month: "long", year: "numeric" });
}

function historyRowHtml(entry) {
  const { record } = entry;
  const day = formatISO(entry.on, { withYear: "auto" });
  if (entry.kind === "service") {
    const meta = [entry.vehicleName, day, record.odometerMiles != null ? formatMiles(record.odometerMiles) : null, record.shop || null]
      .filter(Boolean)
      .join(" · ");
    return `
      <div class="row history-row tappable" data-act="history-service" data-id="${escapeHtml(`${entry.vehicleId}|${record.id}`)}">
        <span class="history-icon" aria-hidden="true">🔧</span>
        <div class="row-main">
          <span class="row-title-text">${escapeHtml(record.title || "Service")}</span>
          <span class="row-meta">${escapeHtml(meta)}</span>
        </div>
        <div class="row-side"><span class="row-amount">${record.costCents ? escapeHtml(formatUSD(record.costCents)) : ""}</span></div>
      </div>`;
  }
  if (entry.kind === "fuel") {
    const meta = [entry.vehicleName, day, formatGallons(record.gallons ?? null), record.station || null].filter(Boolean).join(" · ");
    return `
      <div class="row history-row tappable" data-act="history-fillup" data-id="${escapeHtml(`${entry.vehicleId}|${record.id}`)}">
        <span class="history-icon" aria-hidden="true">⛽</span>
        <div class="row-main">
          <span class="row-title-text">Fill-up${record.fullTank === false ? " (partial)" : ""}</span>
          <span class="row-meta">${escapeHtml(meta)}</span>
        </div>
        <div class="row-side"><span class="row-amount">${record.totalCents ? escapeHtml(formatUSD(record.totalCents)) : ""}</span></div>
      </div>`;
  }
  const meta = [stockEntryLabel(record), day].filter(Boolean).join(" · ");
  return `
    <div class="row history-row">
      <span class="history-icon" aria-hidden="true">📦</span>
      <div class="row-main">
        <span class="row-title-text">${escapeHtml(record.partName || "Part")}</span>
        <span class="row-meta">${escapeHtml(meta)}</span>
      </div>
      <div class="row-side"><span class="row-amount">${escapeHtml(stockChangeText(record))}</span></div>
    </div>`;
}

// The same sheets a vehicle's own page opens, on that vehicle read fresh.
async function openHistoryRecord(act, vehicleId, recordId) {
  const ws = await loadVehicleWorkspace(vehicleId);
  if (act === "history-fillup") {
    const fillup = ws.fillups.find((candidate) => candidate.id === recordId);
    return fillup ? openFillupForm(ws, fillup) : false;
  }
  const service = ws.services.find((candidate) => candidate.id === recordId);
  return service ? openCompletedServiceForm(ws, service, ws.odometerMiles) : false;
}

// ---------------------------------------------------------------------------
// Parts and supplies
//
// One shelf for the whole garage rather than a list per vehicle: a case of oil
// or a box of wiper blades gets used on whichever car needs it. Quantities are
// changed with an atomic increment, never by writing a number worked out from
// what was read a moment ago, so two phones logging service at once can't undo
// each other's arithmetic.
// ---------------------------------------------------------------------------

const PART_UNITS = ["each", "qt", "gal", "L", "oz", "box", "set", "pair", "ft", "jug", "bottle", "can", "tube", "bag", "case"];
// What a measured item's amount is given in, as opposed to what it comes in.
const MEASURE_UNITS = ["qt", "gal", "L", "oz", "ml", "lb", "ft"];

// "2 jugs", "1 jug", "4 qt": a container or a pack reads in the plural, a
// measure or "each" never does.
const PLURAL_UNITS = { jug: "jugs", bottle: "bottles", can: "cans", tube: "tubes", bag: "bags", case: "cases", box: "boxes", set: "sets", pair: "pairs" };
function unitText(quantity, unit) {
  const name = unit || "each";
  return Math.abs(quantity) === 1 || !PLURAL_UNITS[name] ? name : PLURAL_UNITS[name];
}

// How a part is bought, when that isn't one at a time: a box of 6 qt of oil,
// a case of 12 cans. The shelf still counts the quart or the can -- what a job
// uses -- and a purchase is entered by the box, so "bought 2" adds 12.
const PACKAGE_NAMES = ["box", "case", "pack", "jug", "bottle", "can", "bag", "set"];

function packageOf(part) {
  const per = Number(part?.perPackage);
  return part && part.packageName && per > 0 && partKind(part) !== "tool" ? { name: part.packageName, per } : null;
}

// "box of 6 qt"
function packageText(part) {
  const pkg = packageOf(part);
  return pkg ? `${pkg.name} of ${roundQty(pkg.per)} ${unitText(pkg.per, part.unit)}` : "";
}

// What one costs the way it's bought: the box's own price where it's known,
// since a quart's share of it is rounded to the cent and six of those don't
// always add back up to the box.
function buyPriceCents(part) {
  const pkg = packageOf(part);
  if (!pkg) return part.unitCostCents || null;
  return part.packageCostCents || (part.unitCostCents ? Math.round(part.unitCostCents * pkg.per) : null);
}

// "$37.00 per box", "$8.99 per qt", "$9.00 each"
function buyPriceText(part) {
  const cents = buyPriceCents(part);
  if (!cents) return "";
  const per = packageOf(part)?.name || (part.unit && part.unit !== "each" ? part.unit : null);
  return `${formatUSD(cents)} ${per ? `per ${per}` : "each"}`;
}

// A part's name with its size, and its number when another part reads the same.
function partLabel(part, parts = []) {
  const short = (p) => [p.name, p.size].filter(Boolean).join(" ");
  const clash = parts.some((other) => other.id !== part.id && short(other) === short(part));
  return short(part) + (clash && part.partNumber ? ` #${part.partNumber}` : "");
}

// What covers a shortfall: whole packages if it comes in them. `units` is in
// what the shelf counts.
function packsFor(part, units) {
  const pkg = packageOf(part);
  const need = Math.max(0, Number(units) || 0);
  if (!pkg) return { packages: roundQty(need), units: roundQty(need), text: [roundQty(need), part.unit && part.unit !== "each" ? unitText(need, part.unit) : null].filter((x) => x !== null).join(" ") };
  const packages = Math.max(1, Math.ceil(need / pkg.per - 1e-9));
  return {
    packages,
    units: roundQty(packages * pkg.per),
    text: `${packages} ${unitText(packages, pkg.name)} (${roundQty(packages * pkg.per)} ${unitText(2, part.unit)})`,
  };
}

const PART_CATEGORIES = [
  "Filters",
  "Fluids",
  "Brakes",
  "Tires & wheels",
  "Belts & hoses",
  "Ignition",
  "Electrical",
  "Wipers",
  "Lighting",
  "Shop supplies",
];

function renderPartsView() {
  $app.innerHTML = `
    <div class="page-head">
      <h1>Inventory</h1>
      <div class="page-head-actions">
        <button class="secondary small" data-act="view-purchases">🧾 Purchases</button>
        <button class="secondary small" data-act="add-part">+ Add a part</button>
      </div>
    </div>
    <p class="hint" id="parts-intro"></p>
    <div class="shelf-tools" id="shelf-tools" hidden>
      <input type="search" id="parts-search" placeholder="Search the shelf" autocomplete="off" />
      <div class="chip-row" id="parts-vehicles"></div>
      <div class="check-row vendor-filter" id="parts-categories"></div>
    </div>
    <div id="parts-starts"></div>
    <div id="parts-list"><p class="loading">Loading…</p></div>
  `;

  // `log` is each part's stock-log entries, newest first, for the line of
  // recent history under it. `search` and `category` narrow what's shown.
  // `vehicle` narrows the shelf to what fits one vehicle; `lowOnly` turns it
  // into the shopping list, grouped by the store each part comes from.
  const state = { parts: [], vehicles: [], reserved: new Map(), log: new Map(), search: params.get("store") || params.get("q") || "", category: null, vehicle: null, lowOnly: params.has("low") };
  document.getElementById("parts-search").value = state.search;
  document.getElementById("parts-search").addEventListener("input", (event) => {
    state.search = event.target.value;
    draw();
  });
  $app.addEventListener("click", (event) => {
    const target = event.target.closest("[data-act]");
    if (!target) return;
    if (target.dataset.act === "filter-category") {
      const category = target.dataset.id || null;
      state.category = state.category === category ? null : category;
      draw();
      return;
    }
    if (target.dataset.act === "filter-vehicle") {
      const vehicle = target.dataset.id || null;
      state.vehicle = state.vehicle === vehicle ? null : vehicle;
      draw();
      return;
    }
    if (target.dataset.act === "filter-low") {
      state.lowOnly = !state.lowOnly;
      draw();
      return;
    }
    Promise.resolve(handlePartsAction(target.dataset.act, target.dataset.id, state)).catch(reportActionFailure);
  });

  const listEl = document.getElementById("parts-list");

  // Drawing happens inside snapshot callbacks, where a throw is swallowed by
  // the SDK -- so without this, one malformed record would leave the page on
  // "Loading…" forever with nothing to say why. Say it in place instead.
  const draw = () => {
    // Something that finished after the page was left.
    if (!listEl.isConnected) return;
    try {
      drawParts(listEl, state);
    } catch (err) {
      console.error("Couldn't draw the parts list", err);
      listEl.innerHTML = `<p class="empty">Couldn't show the parts list.<br /><span class="hint">${escapeHtml(err.message || String(err))}</span></p>`;
    }
  };

  // Only needed to name the vehicles a part fits -- the shelf itself renders
  // without waiting on them, and one that can't be read just goes unnamed.
  onSnapshot(
    collection(db, "vehicles"),
    (snap) => {
      state.vehicles = snap.docs.map((d) => ({ id: d.id, name: d.data().name }));
      state.vehicles.sort(byVehicleName);
      if (state.parts.length) draw();
    },
    (err) => console.warn("Couldn't read the vehicle list", err)
  );
  // What's set aside for scheduled jobs, across every vehicle in one
  // collection-group query. Only needed for that breakdown -- the shelf
  // itself, same as the vehicle list above, renders fine without it.
  watchScheduledServices(
    (services) => {
      // A bad record here only costs the "set aside" breakdown, never the
      // shelf itself.
      try {
        state.reserved = setAsideByPart(services);
        state.committed = committedByPart(services);
      } catch (err) {
        console.warn("Couldn't work out what's reserved across the garage", err);
        state.reserved = new Map();
      }
      if (state.parts.length) draw();
    },
    (err) => console.warn("Couldn't read what's reserved across the garage", err)
  );
  // Only for each row's line of recent history -- like the two above, the
  // shelf draws without it -- so only the recent stretch of the log is read,
  // not every entry ever made.
  state.redraw = draw;
  onSnapshot(
    recentStockLog(),
    (snap) => {
      state.log = stockLogByPart(snap.docs.map((d) => ({ id: d.id, ...d.data() })));
      if (state.parts.length) draw();
    },
    (err) => console.warn("Couldn't read the stock log", err)
  );
  onSnapshot(
    collection(db, "parts"),
    (snap) => {
      state.parts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      state.parts.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));

      draw();
      checkAllCounts(() => state.parts)
        .then((checked) => checked && draw())
        .catch((err) => console.warn("Couldn't check the counts against their history", err));
      // The one-time move to physical counting, if it's still to make -- once
      // the shelf is on screen, never racing the page's own first reads.
      // Any count it changes comes back through this same listener.
      if (!state.swept) {
        state.swept = true;
        ensurePhysicalStock();
      }
    },
    (err) => {
      console.error("Couldn't load the parts list", err);
      listEl.innerHTML = `<p class="empty">Couldn't load the parts list.<br /><span class="hint">${escapeHtml(
        isPermissionDenied(err)
          ? "The database refused to read it. Publish firestore.rules from this repo in your Firebase console, then reload."
          : err.message
      )}</span></p>`;
    }
  );
}

// Every scheduled job in the garage, live. Only scheduled ones are read --
// a done job never sets anything aside, and they're most of the history --
// which takes a collection-group index on `status` that a Firebase project
// doesn't have until someone adds it (see the README). Until then Firestore
// refuses the filtered query, and this falls back to reading every service,
// which is what it always did: slower as the history grows, but right.
function watchScheduledServices(onServices, onError) {
  const toServices = (snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter((s) => s.status !== "done");
  onSnapshot(
    query(collectionGroup(db, "services"), where("status", "==", "scheduled")),
    (snap) => onServices(toServices(snap)),
    (err) => {
      if (err?.code !== "failed-precondition") return onError(err);
      console.info("No collection-group index on services.status yet -- reading every service instead.", err.message);
      onSnapshot(collectionGroup(db, "services"), (snap) => onServices(toServices(snap)), onError);
    }
  );
}

// How far back the shelf's history lines and the Purchases page look before
// being asked for more: enough for what's recent, without reading every
// entry the log has ever had on each visit.
const RECENT_LOG_DAYS = 90;
const recentStockLog = () =>
  query(collection(db, "purchases"), where("purchasedOn", ">=", addDaysISO(todayISO(), -RECENT_LOG_DAYS)));

function addDaysISO(iso, days) {
  const date = isoToDate(iso);
  date.setDate(date.getDate() + days);
  return isoFromDate(date);
}

// What's already been typed into a field across the shelf, most common first,
// so "Fram" doesn't become "fram" and "FRAM" on three different rows.
function usedValues(parts, key) {
  const counts = new Map();
  for (const part of parts || []) {
    const value = String(part[key] || "").trim();
    if (!value) continue;
    const seen = counts.get(value.toLowerCase());
    if (seen) seen.count += 1;
    else counts.set(value.toLowerCase(), { value, count: 1 });
  }
  return [...counts.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)).map((e) => e.value);
}

// Grouped by category, since that's what a category is for -- but only once
// there's more than one to group into. A shelf where nothing has been
// categorised reads exactly as it always did, one flat list.
function drawParts(listEl, state) {
  drawShelfTools(state);
  const unstarted = state.parts.filter((part) => checkFor(part)?.noStart).length;
  document.getElementById("parts-starts").innerHTML = unstarted
    ? `<button class="secondary small starts-btn" data-act="starting-amounts">${unstarted} item${unstarted === 1 ? " has" : "s have"} no starting amount. Add ${unstarted === 1 ? "it" : "them"}</button>`
    : "";
  // Running low counts what booked jobs have set aside, so it's worked out
  // again whenever either the shelf or the jobs change.
  const low = state.parts.filter((part) => isLowStock(part, state.reserved));
  document.getElementById("parts-intro").textContent = state.parts.length
    ? `${state.parts.length} item${state.parts.length === 1 ? "" : "s"} on the shelf${low.length ? ` · ${low.length} running low` : ""}.`
    : "";
  if (!state.parts.length) {
    listEl.innerHTML = `<p class="empty small">Nothing on the shelf yet. Add the oil, filters and blades you keep
      around, and they can be booked against a service — which takes them back off the shelf.</p>`;
    return;
  }

  const parts = visibleParts(state);
  if (state.lowOnly) {
    listEl.innerHTML = shoppingListHtml(parts, state);
    return;
  }
  if (!parts.length) {
    listEl.innerHTML = `<p class="empty small">Nothing on the shelf matches.</p>`;
    return;
  }

  const groups = new Map();
  for (const part of parts) {
    const key = String(part.category || "").trim() || "";
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(part);
  }

  const list = (parts) =>
    `<div class="list">${parts
      .map((part) => partRowHtml(part, state.vehicles, state.reserved, state.log.get(part.id), state.committed))
      .join("")}</div>`;
  if (groups.size === 1 && groups.has("")) {
    listEl.innerHTML = list(parts);
    return;
  }

  // Named categories first, alphabetically; whatever hasn't been given one
  // brings up the rear rather than heading the page.
  const named = [...groups.keys()].filter(Boolean).sort((a, b) => a.localeCompare(b));
  listEl.innerHTML =
    named.map((key) => `<div class="section-title">${escapeHtml(key)}</div>${list(groups.get(key))}`).join("") +
    (groups.has("") ? `<div class="section-title">Uncategorised</div>${list(groups.get(""))}` : "");
}

// The parts matching the search box and the picked category. The search
// looks at everything a row shows about a part, so "PH7317", "fram" and
// "filter" all find the same oil filter.
function visibleParts(state) {
  const words = state.search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  return state.parts.filter((part) => {
    if (state.category && String(part.category || "").trim() !== state.category) return false;
    // Naming no vehicle means it fits anything, so it shows under each.
    if (state.vehicle && asList(part.fitsVehicleIds).length && !asList(part.fitsVehicleIds).includes(state.vehicle)) return false;
    if (!words.length) return true;
    const text = [part.name, part.brand, part.category, part.partNumber, part.modelNumber, part.size, part.vendor, part.notes]
      .filter(Boolean)
      .join(" ")
      .toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

// The search box once there's a shelf to search, and a chip per category
// once there's more than one to pick between.
function drawShelfTools(state) {
  document.getElementById("shelf-tools").hidden = !state.parts.length;
  const categories = [...new Set(state.parts.map((part) => String(part.category || "").trim()).filter(Boolean))].sort((a, b) =>
    a.localeCompare(b)
  );
  if (state.category && !categories.includes(state.category)) state.category = null;
  if (state.vehicle && !state.vehicles.some((vehicle) => vehicle.id === state.vehicle)) state.vehicle = null;
  const low = state.parts.filter((part) => isLowStock(part, state.reserved)).length;
  document.getElementById("parts-vehicles").innerHTML =
    (state.vehicles.length > 1
      ? [{ id: "", name: "All" }, ...state.vehicles]
          .map(
            (vehicle) => `<button class="chip" data-act="filter-vehicle" data-id="${escapeHtml(vehicle.id)}"
              aria-pressed="${(state.vehicle || "") === vehicle.id}">${escapeHtml(vehicle.name)}</button>`
          )
          .join("")
      : "") +
    `<button class="chip low-chip" data-act="filter-low" aria-pressed="${state.lowOnly}">Running low${low ? ` · ${low}` : ""}</button>`;
  document.getElementById("parts-categories").innerHTML =
    categories.length > 1
      ? `<button class="secondary small vendor-chip${state.category ? "" : " active"}" data-act="filter-category" data-id="">All</button>` +
        categories
          .map(
            (category) =>
              `<button class="secondary small vendor-chip${state.category === category ? " active" : ""}" data-act="filter-category" data-id="${escapeHtml(category)}">${escapeHtml(category)}</button>`
          )
          .join("")
      : "";
}

// `quantity` defaults to the part's own count. A measured item with a size
// given reads in both: "2.4 jugs · 12 qt".
function formatQuantity(part, quantity = Number(part.quantity) || 0) {
  if (partKind(part) === "tool") return "Reusable";
  const rounded = roundQty(quantity);
  const base = `${rounded} ${unitText(rounded, part.unit)}`;
  const { unit: useIn, perBuyUnit } = usageUnit(part);
  return perBuyUnit !== 1 ? `${base} · ${roundQty(quantity * perBuyUnit)} ${useIn}` : base;
}

// The bold figure is what's in the inventory -- the stored `quantity`:
// what's on the shelf, less what scheduled jobs have taken out. The lines
// under it explain the rest: how much of it planned jobs mean to use (and so
// what's free, which the running-low flag and the buy list go by), and how
// much is out for scheduled jobs. On their own lines rather than packed into
// the bold figure, which needs to stay short enough not to wrap oddly on a
// narrow phone.
function reservedLineHtml(part, planned, committed = 0) {
  const lines = [];
  if (planned) {
    const free = roundQty((Number(part.quantity) || 0) - planned);
    lines.push(`${roundQty(planned)} planned · ${free} ${unitText(free, part.unit)} free`);
  }
  if (committed) lines.push(`${roundQty(committed)} ${unitText(committed, part.unit)} out for scheduled jobs`);
  return lines.map((line) => `<span class="row-meta">${escapeHtml(line)}</span>`).join("");
}

// Each part's stock-log entries, newest first.
function stockLogByPart(entries) {
  const byPart = new Map();
  const sorted = [...entries].sort(
    (a, b) =>
      String(b.purchasedOn || "").localeCompare(String(a.purchasedOn || "")) ||
      (b.loggedAt || b.createdAt?.toMillis?.() || 0) - (a.loggedAt || a.createdAt?.toMillis?.() || 0)
  );
  for (const entry of sorted) {
    if (!entry.partId) continue;
    if (!byPart.has(entry.partId)) byPart.set(entry.partId, []);
    byPart.get(entry.partId).push(entry);
  }
  return byPart;
}

// The last couple of things that happened to a part, in a line: "Used on
// Blue Odyssey, Oct 3 · Bought from NAPA, Sep 28". The full story is in its
// history.
function historyLineHtml(entries) {
  if (!entries || !entries.length) return "";
  const text = entries
    .slice(0, 2)
    .map((entry) => `${stockEntryLabel(entry)}, ${formatISO(entry.purchasedOn, { withYear: "auto" })}`)
    .join(" · ");
  return `<span class="row-meta history-line">${escapeHtml(text)}</span>`;
}

function partRowHtml(part, vehicles = [], reservedByPartId = new Map(), recent = [], committedByPartId = new Map()) {
  const low = isLowStock(part, reservedByPartId);
  const reserved = reservedByPartId.get(part.id) || 0;
  const committed = (committedByPartId && committedByPartId.get(part.id)) || 0;
  // Using more than the shelf held leaves a negative count. That's kept
  // rather than clamped -- it means the count was wrong, and hiding it would
  // lose the only evidence of that -- but it's shown as a discrepancy, not as
  // "running low".
  const negative = partKind(part) !== "tool" && (Number(part.quantity) || 0) < 0;
  const meta = [
    part.brand || null,
    part.partNumber ? `#${part.partNumber}` : null,
    part.modelNumber ? `model ${part.modelNumber}` : null,
    part.size || null,
    packageText(part) || null,
    part.vendor ? `from ${part.vendor}` : null,
    buyPriceText(part) || null,
    part.minQuantity ? `keep ${part.minQuantity}+` : null,
  ]
    .filter(Boolean)
    .join(" · ");

  // Naming no vehicle means it fits anything, which needs no saying. A vehicle
  // since deleted is dropped rather than shown as a missing name.
  const fits = asList(part.fitsVehicleIds)
    .map((id) => vehicles.find((vehicle) => vehicle.id === id))
    .filter(Boolean)
    .map((vehicle) => vehicle.name);

  return `
    <div class="row part-row ${negative ? "negative" : low ? "low" : ""} tappable" data-act="edit-part" data-id="${part.id}">
      <div class="row-main">
        <span class="row-title-text">${escapeHtml(part.name)}</span>
        ${meta ? `<span class="row-meta">${escapeHtml(meta)}</span>` : ""}
        ${fits.length ? `<span class="row-meta fits-line">Fits ${escapeHtml(fits.join(", "))}</span>` : ""}
        ${part.notes ? `<span class="row-note">${escapeHtml(part.notes)}</span>` : ""}
        ${historyLineHtml(recent)}
      </div>
      <div class="row-side">
        <span class="part-qty ${negative ? "negative" : low ? "low" : ""}">${escapeHtml(formatQuantity(part))}</span>
        ${reservedLineHtml(part, reserved, committed)}
        ${negative ? `<span class="row-meta">below zero — worth a recount</span>` : ""}
        ${
          checkFor(part) && !checkFor(part).noStart
            ? `<button class="ghost small count-flag" data-act="check-part" data-id="${part.id}">Doesn't add up: history says ${checkFor(part).total}</button>`
            : ""
        }
        <div class="row-actions">
          <button class="ghost use-btn" data-act="use-part" data-id="${part.id}" title="Log what you used">Use</button>
          <button class="ghost use-btn" data-act="log-purchase" data-id="${part.id}" title="Log a purchase">Bought</button>
        </div>
      </div>
    </div>
  `;
}

// The shelf as a shopping list: what's running low, grouped by where it's
// bought, each with how much to buy -- in whole packages when it comes in
// them -- and Bought, which opens the purchase sheet with that filled in.
function shoppingListHtml(parts, state) {
  const shortages = shelfShortages(parts, state.reserved);
  if (!shortages.length) return `<p class="empty small">Nothing's running low${state.vehicle ? " for this vehicle" : ""}.</p>`;
  const byStore = new Map();
  let total = 0;
  for (const need of shortages) {
    const part = parts.find((candidate) => candidate.id === need.partId);
    const buy = packsFor(part, need.short || (need.floor === null ? 1 : 0) || 1);
    const cost = Math.round((buyPriceCents(part) || 0) * buy.packages);
    total += cost;
    const store = need.vendor || "";
    if (!byStore.has(store)) byStore.set(store, { rows: [], cost: 0 });
    const group = byStore.get(store);
    group.cost += cost;
    group.rows.push({ need, part, buy, cost });
  }
  const stores = [...byStore.keys()].sort((a, b) => (!a) - (!b) || a.localeCompare(b));
  const count = shortages.length;
  return `
    <p class="hint shopping-summary">${count} item${count === 1 ? "" : "s"} to buy${total ? ` · about ${escapeHtml(formatUSD(total))}` : ""}.</p>
    ${stores
      .map((store) => {
        const group = byStore.get(store);
        return `<div class="section-title row-title">${escapeHtml(store ? `Buy at ${store}` : "No store set")}
            ${group.cost ? `<span class="store-cost">about ${escapeHtml(formatUSD(group.cost))}</span>` : ""}</div>
          <div class="list">${group.rows
            .map(
              ({ need, part, buy, cost }) => `
            <div class="row shop-row" data-id="${escapeHtml(part.id)}">
              <div class="row-main">
                <span class="row-title-text">${escapeHtml(partLabel(part, state.parts))}</span>
                <span class="row-meta">${escapeHtml(
                  [
                    `Buy ${buy.text}`,
                    `${need.setAside > 0 ? `${roundQty(need.quantity)} free after planned jobs` : `have ${roundQty(need.quantity)}`}${need.floor !== null ? `, keep ${roundQty(need.floor)}+` : ""}`,
                    cost ? `about ${formatUSD(cost)}` : null,
                  ]
                    .filter(Boolean)
                    .join(" · ")
                )}</span>
              </div>
              <div class="row-side">
                <button class="secondary small" data-act="buy-short" data-id="${escapeHtml(part.id)}" data-short="${buy.units}">Bought</button>
              </div>
            </div>`
            )
            .join("")}</div>`;
      })
      .join("")}
  `;
}

function handlePartsAction(action, id, state) {
  switch (action) {
    case "add-part":
      return openPartForm(null, state);
    case "edit-part":
      return openPartForm(state.parts.find((part) => part.id === id) || null, state);
    case "use-part": {
      const part = state.parts.find((candidate) => candidate.id === id);
      return part ? openUseForm(part, state) : null;
    }
    case "log-purchase": {
      const part = state.parts.find((candidate) => candidate.id === id);
      return part ? openPurchaseForm(part, state) : null;
    }
    case "buy-short": {
      const part = state.parts.find((candidate) => candidate.id === id);
      const short = Number(document.querySelector(`[data-act="buy-short"][data-id="${CSS.escape(id)}"]`)?.dataset.short) || null;
      return part ? openPurchaseForm(part, state, { quantity: short }) : null;
    }
    case "check-part": {
      const part = state.parts.find((candidate) => candidate.id === id);
      return part ? openPartHistory(part, state) : null;
    }
    case "starting-amounts":
      return openStartingAmounts(state);
    case "view-purchases":
      goTo("?purchases");
      return null;
    default:
      return null;
  }
}

// ---------------------------------------------------------------------------
// The stock log
//
// Every change to the shelf gets a dated entry saying what moved it: bought,
// used, recounted, a starting count, or booked onto (or back off) a job. The
// shelf's own `quantity` is still the running total, moved with an atomic
// increment so two phones at once can't undo each other -- the log is what
// says how it got there, so a count that's drifted can be traced rather than
// just overwritten.
//
// Entries live in the `purchases` collection, which is where this log
// started: a purchase is simply the "bought" kind, and an entry written
// before kinds existed has none and is a purchase. Keeping one collection
// means the Firestore rules already published cover every kind, rather than
// a new collection every garage would be refused until its rules were
// republished. The same reasoning names the date field: every entry's date
// is `purchasedOn`, whatever kind it is.
//
// What the name and unit were at the time are copied onto the entry rather
// than looked up from the part each time it's read, the same reasoning as a
// service record's own parts list: renaming or removing the part later
// shouldn't change what the log says happened.
// ---------------------------------------------------------------------------

// `change` is what the entry did to the shelf, signed, in the unit the part is
// counted in; `quantity` is its size, always positive -- the purchase log's
// own figure, and the one the rules check.
async function logStock(part, { kind, change, on, ...rest }) {
  await addDoc(collection(db, "purchases"), {
    partId: part.id,
    partName: part.name || "Part",
    kind,
    change,
    quantity: Math.abs(change),
    unit: part.unit || "each",
    purchasedOn: on || todayISO(),
    notes: null,
    ...rest,
    // Orders entries logged on the same day. The server's own timestamp
    // reads as empty until the write reaches it -- which, offline, can be a
    // while -- so the device's clock is what puts a just-logged entry on top.
    loggedAt: Date.now(),
    createdAt: serverTimestamp(),
  });
}

// An entry from before kinds existed is a purchase -- it's all the log held.
const isPurchase = (entry) => !entry.kind || entry.kind === "bought";

// The shelf moves first and the log second -- if the log write then fails,
// the shelf is still right, just missing its record, rather than a logged
// change that never actually landed on the shelf.
async function moveStock(part, change, entry) {
  if (change) await updateDoc(doc(db, "parts", part.id), { quantity: increment(change), updatedAt: serverTimestamp() });
  await logStock(part, { change, ...entry });
}

// ---------------------------------------------------------------------------
// Purchases
// ---------------------------------------------------------------------------

// A tool isn't counted, so buying one is logged for what it cost without
// moving any count.
async function recordPurchase(part, payload) {
  await logStock(part, {
    kind: "bought",
    change: partKind(part) === "tool" ? 0 : payload.quantity,
    quantity: payload.quantity,
    on: payload.purchasedOn,
    totalCents: payload.totalCents,
    unitCostCents: payload.totalCents && payload.quantity ? Math.round(payload.totalCents / payload.quantity) : null,
    vendor: payload.vendor || null,
    notes: payload.notes || null,
    packages: payload.packages ?? null,
    packageName: payload.packageName ?? null,
  });
}

// The shelf moves first and the log second -- if the log write then fails,
// the shelf is still correctly stocked, just missing its record, rather than
// a logged purchase that never actually landed on the shelf.
async function logPartPurchase(part, payload) {
  // The price and the store paid last become the part's own, so the next
  // shopping list estimates from what it actually costs now.
  const latest = {};
  if (payload.totalCents && payload.quantity) latest.unitCostCents = Math.round(payload.totalCents / payload.quantity);
  if (payload.totalCents && payload.packages) latest.packageCostCents = Math.round(payload.totalCents / payload.packages);
  if (payload.vendor) latest.vendor = payload.vendor;
  if (partKind(part) !== "tool") {
    await updateDoc(doc(db, "parts", part.id), { quantity: increment(payload.quantity), ...latest, updatedAt: serverTimestamp() });
  } else if (Object.keys(latest).length) {
    await updateDoc(doc(db, "parts", part.id), { ...latest, updatedAt: serverTimestamp() });
  }
  await recordPurchase(part, payload);
}

async function openPurchaseForm(part, state, { quantity = null } = {}) {
  const pkg = packageOf(part);
  const tool = partKind(part) === "tool";
  const unitsOf = (n) => (pkg ? n * pkg.per : n);
  // A shortfall handed in from elsewhere is in what the shelf counts; the
  // sheet asks in whole packages when the part comes in them.
  const startWith = quantity != null ? (pkg ? packsFor(part, quantity).packages : roundQty(quantity)) : null;
  const calcLine = (n, price) => {
    const count = Number(n);
    if (!(count > 0)) return "";
    const parts = [];
    if (pkg) parts.push(`= ${roundQty(unitsOf(count))} ${unitText(2, part.unit)}`);
    if (Number(price) > 0) parts.push(`${formatUSD(Math.round(Number(price) * 100 * count))} in all`);
    return parts.join(" · ");
  };
  const refreshCalc = (_value, overlay) => {
    const value = (name) => overlay.querySelector(`[data-field="${name}"]`)?.value || "";
    const fieldEl = overlay.querySelector('[data-field="quantity"]')?.closest(".field");
    if (!fieldEl) return;
    let hintEl = fieldEl.querySelector(".field-hint");
    if (!hintEl) {
      hintEl = document.createElement("span");
      hintEl.className = "field-hint buy-calc";
      fieldEl.appendChild(hintEl);
    }
    hintEl.textContent = calcLine(value("quantity"), value("price"));
    hintEl.hidden = !hintEl.textContent;
  };
  const values = await openFormModal({
    title: `Log a purchase`,
    hint: pkg
      ? `${part.name} comes in a ${packageText(part)}. Say how many ${unitText(2, pkg.name)} you bought.`
      : `Adds to ${part.name}'s shelf count and keeps a dated record of what it cost.`,
    fields: [
      { name: "purchasedOn", label: "Date", type: "date", half: true, value: todayISO() },
      {
        name: "quantity",
        label: tool ? "How many" : pkg ? `How many ${unitText(2, pkg.name)}` : `How many (${unitText(2, part.unit)})`,
        type: "number",
        step: pkg ? "1" : "0.01",
        min: 0,
        inputmode: pkg ? "numeric" : "decimal",
        half: true,
        placeholder: pkg ? "1" : "4",
        value: startWith != null ? String(startWith) : "",
        onChange: refreshCalc,
        fireOnOpen: true,
      },
      {
        name: "price",
        label: tool ? "Price (optional)" : pkg ? `Price per ${pkg.name} (optional)` : `Price ${part.unit && part.unit !== "each" ? `per ${part.unit}` : "each"} (optional)`,
        type: "number",
        step: "0.01",
        min: 0,
        inputmode: "decimal",
        half: true,
        value: buyPriceCents(part) ? (buyPriceCents(part) / 100).toFixed(2) : "",
        placeholder: pkg ? "37.00" : "8.99",
        onChange: refreshCalc,
      },
      {
        name: "vendor",
        label: "From (optional)",
        type: "text",
        half: true,
        value: part.vendor || "",
        suggestions: usedValues(state.parts, "vendor"),
      },
      { name: "notes", label: "Notes (optional)", type: "text", placeholder: "On sale" },
    ],
    submitLabel: "Log it",
    validate: (v) => {
      if (!(Number(v.quantity) > 0)) return `How many ${pkg ? unitText(2, pkg.name) : ""} did you buy?`.replace("  ", " ");
      if (pkg && !Number.isInteger(Number(v.quantity))) return `Whole ${unitText(2, pkg.name)}, please — a part-used one is a Recount.`;
      if (v.price && !Number.isFinite(Number(v.price))) return "That price doesn't look like a number.";
      return null;
    },
  });
  if (!values) return;

  const count = Number(values.quantity);
  await logPartPurchase(part, {
    quantity: unitsOf(count),
    totalCents: values.price ? Math.round(dollarsToCents(values.price) * count) : null,
    vendor: values.vendor || null,
    purchasedOn: values.purchasedOn,
    notes: values.notes || null,
    packages: pkg ? count : null,
    packageName: pkg ? pkg.name : null,
  });
  showToast(pkg ? `Added ${roundQty(unitsOf(count))} ${unitText(2, part.unit)}` : "Purchase logged");
  return true;
}

// Using something straight off the shelf -- topping up washer fluid, a few
// rags -- without it having to be part of a service record. The amount is
// asked in whatever unit the part is used in; the shelf moves in the unit it's
// counted in.
async function openUseForm(part, state) {
  const tool = partKind(part) === "tool";
  const { unit: useIn } = usageUnit(part);
  const onShelf = Math.round(toUsageUnits(part, physicalQuantity(part, state)) * 100) / 100;
  const vehicles = state.vehicles || [];
  const values = await openFormModal({
    title: `Use ${part.name}`,
    hint: tool ? "Logs where it was used. A tool isn't used up, so nothing comes off the shelf." : `${onShelf} ${useIn} on the shelf.`,
    fields: [
      { name: "usedOn", label: "Date", type: "date", half: true, value: todayISO() },
      tool ? null : {
        name: "amount",
        label: `How much (${useIn})`,
        type: "number",
        step: "0.01",
        min: 0,
        inputmode: "decimal",
        half: true,
        value: "1",
      },
      vehicles.length
        ? {
            name: "vehicleId",
            label: "On (optional)",
            type: "select",
            value: "",
            options: [{ value: "", label: "— nothing in particular —" }, ...vehicles.map((v) => ({ value: v.id, label: v.name }))],
          }
        : null,
      { name: "notes", label: "Notes (optional)", type: "text", placeholder: "Topped off" },
    ].filter(Boolean),
    submitLabel: "Log it",
    validate: (v) => (tool || Number(v.amount) > 0 ? null : "How much did you use?"),
  });
  if (!values) return;

  const amount = tool ? null : Number(values.amount);
  await moveStock(part, tool ? 0 : -toBuyUnits(part, amount), {
    kind: "used",
    on: values.usedOn,
    amount,
    amountUnit: tool ? null : useIn,
    vehicleId: values.vehicleId || null,
    vehicleName: vehicles.find((v) => v.id === values.vehicleId)?.name || null,
    notes: values.notes || null,
  });
  showToast("Logged");
}

// Saying what's actually on the shelf, rather than typing over the stored
// figure: the difference goes in the log, so a count that drifted stays
// visible as a recount instead of quietly disappearing.
//
// It also settles a history that doesn't come to the count (see partLedger),
// so afterwards the two agree. When what's there is what the history says,
// only the count was wrong, and nothing needs adding to the history.
async function openRecountForm(part, state) {
  const unit = part.unit || "each";
  const amount = (n) => `${roundQty(n)} ${unitText(n, unit)}`;
  const ledger = await whileOpening(readPartLedger(part));
  const gap = ledger ? ledger.gap : 0;
  const current = physicalQuantity(part, state);
  const values = await openFormModal({
    title: `Recount ${part.name}`,
    hint: gap
      ? `The count says ${amount(current)}, but the history comes to ${amount(ledger.total)}. Go by what's really there and both will match.`
      : `The app thinks ${amount(current)}.`,
    fields: [
      {
        name: "counted",
        label: `On the shelf right now (${unit})`,
        type: "number",
        step: "0.01",
        min: 0,
        inputmode: "decimal",
        // Left for them to look when the app's own figures disagree.
        value: gap && !ledger.noStart ? "" : String(roundQty(current)),
      },
      { name: "notes", label: "Notes (optional)", type: "text", placeholder: "Found a spare in the van" },
    ],
    submitLabel: "Save count",
    validate: (v) => (v.counted !== "" && Number(v.counted) >= 0 ? null : "How many are there?"),
  });
  if (!values) return false;

  const counted = Number(values.counted);
  const change = roundQty(counted - current);
  if (!change && !gap) {
    showToast("Count matches");
    return true;
  }
  if (change) await updateDoc(doc(db, "parts", part.id), { quantity: increment(change), updatedAt: serverTimestamp() });
  // What was there before anything was logged is its own entry, so a recount
  // on top of it still says only what the recount found.
  if (ledger?.noStart) await logStartingAmount(part, ledger);
  const unexplained = ledger?.noStart || !ledger ? change : roundQty(counted - ledger.total);
  if (unexplained) await logStock(part, { kind: "recount", change: unexplained, countedTo: counted, notes: values.notes || null });
  countChecks.delete(part.id);
  showToast(change ? "Count updated" : "Count and history match now");
  return true;
}

// Dated from the first thing known to have happened to it, so the running
// total makes sense from there on.
function logStartingAmount(part, ledger) {
  const first = ledger.rows.map((row) => row.on).filter(Boolean).sort()[0];
  const today = todayISO();
  return logStock(part, { kind: "start", change: ledger.gap, on: first && first < today ? first : today });
}

const roundQty = (n) => Math.round((Number(n) || 0) * 100) / 100;

// What's physically on the shelf: the stored count. (`state` is unused now
// that booked jobs no longer take parts off; kept so callers read the same.)
function physicalQuantity(part, _state) {
  return Number(part.quantity) || 0;
}

// Which job a part on a service went on. A visit covering several jobs
// records that per part; without it (older records, or a part nobody picked a
// job for) a single-job record is still unambiguous, and a visit is named by
// all of its jobs rather than by whichever happens to be first.
function jobForPart(service, used) {
  if (used && used.forJob) return used.forJob;
  const jobs = serviceItems(service)
    .map((item) => item.title)
    .filter(Boolean);
  if (jobs.length > 1) return jobs.join(", ");
  return jobs[0] || service.title || "Service";
}

// How a log entry reads, in a few words.
function stockEntryLabel(entry) {
  switch (entry.kind) {
    case "used":
      return entry.vehicleName ? `Used on ${entry.vehicleName}` : "Used";
    case "recount":
      return entry.countedTo != null ? `Recounted to ${roundQty(entry.countedTo)}` : "Recounted";
    case "start":
      return "Starting count";
    case "job":
      if (entry.done && entry.change <= 0) return `Used on ${entry.serviceTitle || "a job"}`;
      return entry.change < 0 ? `Out for ${entry.serviceTitle || "a job"}` : `Back from ${entry.serviceTitle || "a job"}`;
    default: {
      const packs = entry.packages && entry.packageName ? ` ${roundQty(entry.packages)} ${unitText(entry.packages, entry.packageName)}` : "";
      return entry.vendor ? `Bought${packs} from ${entry.vendor}` : `Bought${packs}`;
    }
  }
}

function stockChangeText(entry) {
  if (entry.kind === "used" && entry.amount == null && !entry.change) return "";
  // A finished job says what it used; whether that moved the shelf just now
  // or back when it was booked isn't the point.
  if (entry.kind === "job" && entry.done && entry.change <= 0) return `${roundQty(entry.quantity)} ${entry.unit || "each"} used`;
  if (entry.kind === "used" && entry.amount != null) return `−${roundQty(entry.amount)} ${entry.amountUnit || entry.unit || "each"}`;
  const change = entry.change != null ? Number(entry.change) : Number(entry.quantity) || 0;
  return `${change < 0 ? "−" : "+"}${roundQty(Math.abs(change))} ${entry.unit || "each"}`;
}

// What "start from an existing part" loads into the rest of the sheet --
// everything about the product, not the batch. Quantity is left alone: it's
// how much of this new batch is on the shelf, not something to copy. An
// empty `part` (picking "start blank" after having picked something else)
// clears every field back the same way, so switching templates never leaves
// the last one's values behind.
function fillPartTemplate(overlay, part) {
  const set = (name, value) => {
    const input = overlay.querySelector(`[data-field="${name}"]`);
    if (input) input.value = value;
  };
  set("name", part?.name || "");
  set("kind", part ? partKind(part) : "count");
  set("brand", part?.brand || "");
  set("category", part?.category || "");
  set("partNumber", part?.partNumber || "");
  set("modelNumber", part?.modelNumber || "");
  set("size", part?.size || "");
  set("vendor", part?.vendor || "");
  set("unit", part?.unit || "each");
  set("useUnit", part?.useUnit || "");
  set("unitsPerBuyUnit", part?.unitsPerBuyUnit != null ? String(part.unitsPerBuyUnit) : "");
  set("minQuantity", part?.minQuantity != null ? String(part.minQuantity) : "");
  set("packageName", packageOf(part)?.name || "");
  set("perPackage", packageOf(part) ? String(packageOf(part).per) : "");
  set("unitCost", part && buyPriceCents(part) ? (buyPriceCents(part) / 100).toFixed(2) : "");
  set("notes", part?.notes || "");
  const fits = new Set(asList(part?.fitsVehicleIds));
  overlay.querySelectorAll('[data-check="fitsVehicleIds"]').forEach((box) => {
    box.checked = fits.has(box.value);
  });
  applyPartKind(overlay);
}

// A part's own history: what's been bought (the purchase log) and where
// it's gone (every service across the garage that's used or reserved it).
// Read fresh each time this opens rather than kept live on the page's own
// state -- it's a look-back, not something that needs to update while
// someone's standing here reading it, so there's no reason to hold either
// list in memory before it's actually asked for.
async function openPartHistory(part, state) {
  const { ledger, services } = await whileOpening(readPartHistory(part));
  const tool = partKind(part) === "tool";
  const amount = (n) => `${roundQty(n)} ${unitText(Math.abs(n), part.unit)}`;
  const vehicleName = (id) => state.vehicles.find((vehicle) => vehicle.id === id)?.name || "a vehicle since removed";

  // Newest first, like a bank statement: what each did, and what it left.
  const rowHtml = ({ on, change, leaves, entry, service, used }) => {
    const purchase = entry && isPurchase(entry);
    const title = service ? jobForPart(service, used) : stockEntryLabel(entry);
    const meta = service
      ? [vehicleName(service.vehicleId), on ? formatISO(on) : null, service.status === "done" ? "used" : "scheduled"]
      : [on ? formatISO(on) : null, purchase && entry.totalCents ? formatUSD(entry.totalCents) : null, entry.notes];
    return `
      <div class="row ledger-row">
        <div class="row-main">
          <span class="row-title-text">${escapeHtml(title)}</span>
          <span class="row-meta">${escapeHtml(meta.filter(Boolean).join(" · "))}</span>
        </div>
        <div class="row-side">
          <span class="part-qty">${escapeHtml(entry ? stockChangeText(entry) : `${change < 0 ? "−" : "+"}${amount(Math.abs(change))}`)}</span>
          ${tool ? "" : `<span class="row-meta">${escapeHtml(String(leaves))} left</span>`}
          ${
            formsAreLocked() || !entry || entry.kind === "job"
              ? ""
              : purchase
                ? `<button class="ghost small undo-btn" data-edit-purchase="${escapeHtml(entry.id)}">Edit</button>`
                : `<button class="ghost small undo-btn" data-undo="${escapeHtml(entry.id)}">Undo</button>`
          }
        </div>
      </div>`;
  };
  const planned = services.flatMap((service) =>
    service.status === "done" || isCommitted(service) ? [] : neededBy(service).filter((used) => used.partId === part.id).map((used) => ({ service, used }))
  );
  const plannedHtml = ({ service, used }) => `
      <div class="row">
        <div class="row-main">
          <span class="row-title-text">${escapeHtml(jobForPart(service, used))}</span>
          <span class="row-meta">${escapeHtml(vehicleName(service.vehicleId))}${service.dueOn ? ` · ${escapeHtml(formatISO(service.dueOn))}` : ""} · planned</span>
        </div>
        <div class="row-side"><span class="part-qty">${escapeHtml(String(used.quantity))} ${escapeHtml(used.unit || part.unit || "each")}</span></div>
      </div>`;

  const { rows, gap, total, noStart } = ledger;
  const verdict = tool || !rows.length && !gap
    ? ""
    : gap
      ? `<div class="ledger-gap" role="status">
          <strong>${noStart ? "No starting amount" : "This doesn't add up"}</strong>
          <span>The count says ${escapeHtml(amount(ledger.count))}, but the history comes to ${escapeHtml(amount(total))}. ${
            noStart
              ? `Probably what you already had when you started: ${escapeHtml(amount(gap))}.`
              : "A purchase or a use may be missing or wrong below. Put that right first, or if the history is right, count what's there."
          }</span>
          ${formsAreLocked() ? "" : `<button type="button" class="small" data-fix-count>Count what's there</button>`}
        </div>`
      : `<p class="hint ledger-ok">✓ The history adds up to the count.</p>`;

  const overlay = buildModal(`
    <h2>${escapeHtml(part.name)}</h2>
    <p class="hint">${escapeHtml(tool ? "Reusable" : `${formatQuantity(part)} on the shelf`)}${part.vendor ? ` · from ${escapeHtml(part.vendor)}` : ""}${buyPriceText(part) ? ` · ${escapeHtml(buyPriceText(part))}` : ""}</p>
    ${verdict}
    <div class="section-title">What's happened${rows.length ? ` (${rows.length})` : ""}</div>
    ${rows.length ? `<div class="list">${[...rows].reverse().map(rowHtml).join("")}</div>` : `<p class="empty small">Nothing logged yet.</p>`}
    ${planned.length ? `<div class="section-title">Planned (${planned.length})</div><p class="hint">Still on the shelf until the job is scheduled.</p><div class="list">${planned.map(plannedHtml).join("")}</div>` : ""}
    <div class="modal-actions">
      <button id="history-close">Close</button>
    </div>
  `);
  overlay.querySelector("#history-close").addEventListener("click", () => overlay.remove());
  overlay.addEventListener("click", (event) => {
    const button = event.target.closest("[data-undo], [data-edit-purchase], [data-fix-count]");
    if (!button) return;
    const id = button.dataset.undo || button.dataset.editPurchase;
    const entry = rows.find((row) => row.entry?.id === id)?.entry;
    const work = button.dataset.undo ? confirmUndoStockEntry(entry) : entry ? openEditPurchaseForm(entry) : openRecountForm(part, state);
    Promise.resolve(work)
      .then(async (changed) => {
        if (!changed) return;
        overlay.remove();
        // Back to the same sheet, showing what that did.
        const now = await getDoc(doc(db, "parts", part.id));
        if (now.exists()) await openPartHistory({ id: part.id, ...now.data() }, state);
      })
      .catch(reportActionFailure);
  });
  state.redraw?.();
}

const servicesFrom = (snap) => snap.docs.map((d) => ({ id: d.id, vehicleId: d.ref.path.split("/")[1], ...d.data() }));

async function readPartHistory(part) {
  const [purchases, services, vehicles] = await Promise.all([
    getDocs(query(collection(db, "purchases"), where("partId", "==", part.id))),
    getDocs(collectionGroup(db, "services")),
    getDocs(collection(db, "vehicles")),
  ]);
  const list = servicesFrom(services);
  const ledger = partLedger(part, purchases.docs.map((d) => ({ id: d.id, ...d.data() })), list, new Set(vehicles.docs.map((d) => d.id)));
  // With no signal this device's copy can be missing records, which would
  // look like a history that doesn't add up.
  const complete = ![purchases, services, vehicles].some((snap) => snap.metadata?.fromCache);
  if (!complete) ledger.gap = 0;
  else countChecks.set(part.id, ledger);
  return { ledger, services: list, complete };
}
const readPartLedger = async (part) => {
  const { ledger, complete } = await readPartHistory(part);
  return complete ? ledger : null;
};

// Every part's ledger, worked out once each time the app is opened, after the
// shelf is on screen: it takes every service there's been. Everything the app
// does moves a part's count and its history together, so what's between them
// holds until it's put right, which is when a check is dropped.
const countChecks = new Map();
let countsChecked = false;

async function checkAllCounts(parts) {
  if (countsChecked) return false;
  countsChecked = true;
  try {
    const [purchases, services, vehicles] = await Promise.all([
      getDocs(collection(db, "purchases")),
      getDocs(collectionGroup(db, "services")),
      getDocs(collection(db, "vehicles")),
    ]);
    if ([purchases, services, vehicles].some((snap) => snap.metadata?.fromCache)) {
      countsChecked = false;
      return false;
    }
    const entries = purchases.docs.map((d) => ({ id: d.id, ...d.data() }));
    const list = servicesFrom(services);
    const ids = new Set(vehicles.docs.map((d) => d.id));
    for (const part of parts()) countChecks.set(part.id, partLedger(part, entries, list, ids));
    return true;
  } catch (err) {
    countsChecked = false;
    throw err;
  }
}

// What's wrong between a part's count and its history, if anything.
function checkFor(part) {
  const check = countChecks.get(part.id);
  return check && check.gap ? { gap: check.gap, noStart: check.noStart, rows: check.rows, total: roundQty(part.quantity - check.gap) } : null;
}

// Parts whose only trouble is that what was already there was never written
// down: today's count is taken as right, and the difference as that amount.
async function openStartingAmounts(state) {
  const missing = state.parts.map((part) => ({ part, check: checkFor(part) })).filter(({ check }) => check?.noStart);
  if (!missing.length) return;
  const values = await openFormModal({
    title: "Add starting amounts",
    hint: "These were on the shelf before the app kept track, so their history starts short. Untick any whose count looks wrong and recount that one instead. No counts change.",
    fields: missing.map(({ part, check }, i) => ({
      name: `on${i}`,
      label: `${[part.name, part.size, part.partNumber && `#${part.partNumber}`].filter(Boolean).join(" ")}: ${roundQty(part.quantity)} ${unitText(part.quantity, part.unit)} now, started with ${check.gap}`,
      type: "checkbox",
      value: true,
    })),
    submitLabel: "Add them",
    validate: (v) => (missing.some((_m, i) => v[`on${i}`]) ? null : "Tick at least one."),
  });
  if (!values) return;
  const picked = missing.filter((_m, i) => values[`on${i}`]);
  await Promise.all(picked.map(({ part, check }) => logStartingAmount(part, check)));
  picked.forEach(({ part }) => countChecks.delete(part.id));
  showToast(`Added ${picked.length} starting amount${picked.length === 1 ? "" : "s"}`);
  state.redraw?.();
}

// Putting a logged purchase right. The shelf moves by the difference.
async function openEditPurchaseForm(purchase) {
  const unit = purchase.unit || "each";
  const values = await openFormModal({
    title: "Edit purchase",
    hint: purchase.partName,
    fields: [
      { name: "purchasedOn", label: "Date", type: "date", half: true, value: purchase.purchasedOn || todayISO() },
      { name: "quantity", label: `How many (${unitText(2, unit)})`, type: "number", step: "0.01", min: 0, inputmode: "decimal", half: true, value: String(roundQty(purchase.quantity)) },
      { name: "price", label: "Price in all (optional)", type: "number", step: "0.01", min: 0, inputmode: "decimal", half: true, value: purchase.totalCents ? (purchase.totalCents / 100).toFixed(2) : "" },
      { name: "vendor", label: "From (optional)", type: "text", half: true, value: purchase.vendor || "" },
      { name: "notes", label: "Notes (optional)", type: "text", value: purchase.notes || "" },
    ],
    submitLabel: "Save changes",
    destructive: { label: "Delete this purchase" },
    validate: (v) => {
      if (!(Number(v.quantity) > 0)) return "How many did you buy?";
      if (!v.purchasedOn) return "When did you buy it?";
      return null;
    },
  });
  if (!values) return false;
  if (values.__destructive) return confirmDeletePurchase(purchase);

  const quantity = Number(values.quantity);
  const was = stockEntryChange(purchase);
  // A tool's purchase never moved a count, and still doesn't.
  const change = purchase.change === 0 ? 0 : quantity;
  const totalCents = values.price ? dollarsToCents(values.price) : null;
  if (roundQty(change - was)) {
    await updateDoc(doc(db, "parts", purchase.partId), { quantity: increment(roundQty(change - was)), updatedAt: serverTimestamp() });
  }
  await updateDoc(doc(db, "purchases", purchase.id), {
    purchasedOn: values.purchasedOn,
    quantity,
    change,
    totalCents,
    unitCostCents: totalCents ? Math.round(totalCents / quantity) : null,
    vendor: values.vendor || null,
    notes: values.notes || null,
    ...(quantity === Number(purchase.quantity) ? {} : { packages: null, packageName: null }),
  });
  countChecks.delete(purchase.partId);
  showToast("Purchase updated");
  return true;
}

async function confirmUndoStockEntry(entry) {
  const change = stockEntryChange(entry);
  const confirmed = await openConfirmModal({
    title: "Undo this?",
    message: `“${stockEntryLabel(entry)}” comes off ${entry.partName || "the part"}'s log${
      change ? `, and its count goes ${change < 0 ? "back up" : "back down"} by ${roundQty(Math.abs(change))} ${entry.unit || "each"}` : ""
    }.`,
    confirmLabel: "Undo",
    danger: true,
  });
  if (!confirmed) return false;
  await undoStockEntry(entry);
  showToast("Undone");
  return true;
}

// What an entry did to the shelf. One from before `change` existed is a
// purchase, which added its whole quantity.
const stockEntryChange = (entry) =>
  entry.change != null ? Number(entry.change) || 0 : isPurchase(entry) ? Number(entry.quantity) || 0 : 0;

// Takes an entry back off the log and its effect back off the shelf -- the
// shelf first, for the same reason moveStock moves it first.
async function undoStockEntry(entry) {
  countChecks.delete(entry.partId);
  const change = stockEntryChange(entry);
  try {
    if (change) await updateDoc(doc(db, "parts", entry.partId), { quantity: increment(-change), updatedAt: serverTimestamp() });
  } catch (err) {
    // The part itself may have been removed since -- the entry still goes,
    // there's just no shelf left to put it back onto.
    console.warn("Couldn't reverse the shelf for an undone entry", err);
  }
  await deleteDoc(doc(db, "purchases", entry.id));
}

// Shows the part sheet's fields for the kind picked, worded for it: a counted
// item has a unit and a count; a measured one comes in a container holding
// so much of something; a tool has neither. Hidden fields are ignored on save.
// Called with no kind to re-word for a changed unit.
function applyPartKind(overlay, kind = overlay.querySelector('[data-field="kind"]')?.value || "count") {
  const value = (name) => overlay.querySelector(`[data-field="${name}"]`)?.value || "";
  const fieldEl = (name) => overlay.querySelector(`[data-field="${name}"]`)?.closest(".field");
  const show = (name, visible) => {
    const el = fieldEl(name);
    if (el) el.hidden = !visible;
  };
  const label = (name, text) => {
    const el = fieldEl(name)?.querySelector("label");
    if (el) el.textContent = text;
  };
  const hint = (name, text) => {
    const el = fieldEl(name);
    if (!el) return;
    let hintEl = el.querySelector(".field-hint");
    if (!hintEl) {
      hintEl = document.createElement("span");
      hintEl.className = "field-hint";
      el.appendChild(hintEl);
    }
    hintEl.textContent = text;
    hintEl.hidden = !text;
  };

  const tool = kind === "tool";
  const measure = kind === "measure";
  for (const name of ["unit", "quantity", "minQuantity"]) show(name, !tool);
  show("useUnit", measure);
  show("unitsPerBuyUnit", measure && !!value("useUnit"));
  show("packageName", !tool);
  show("perPackage", !tool && !!value("packageName"));

  const unit = value("unit") || "each";
  const units = unitText(2, unit);
  if (value("packageName")) {
    label("perPackage", `How many ${units} in one ${value("packageName")}`);
    const per = Number(value("perPackage"));
    hint("perPackage", per > 0 ? `Buying 2 adds ${roundQty(per * 2)} ${units} to the shelf.` : "");
  }
  if (measure) {
    label("unit", "Comes in");
    label("useUnit", "Measured in (optional)");
    hint("useUnit", "Leave blank to count it by the " + unit + ".");
    label("unitsPerBuyUnit", `How many ${value("useUnit") || "of it"} in one ${unit}`);
    label("quantity", `On the shelf now (${units})`);
    label("minQuantity", `Running low at (${units}, optional)`);
    label("unitCost", `Cost per ${unit} (optional)`);
  } else {
    label("unit", "Counted in");
    label("quantity", "On the shelf now");
    label("minQuantity", "Running low at (optional)");
    label("unitCost", tool ? "Cost (optional)" : "Cost each (optional)");
  }
  if (!tool && value("packageName")) label("unitCost", `Cost per ${value("packageName")} (optional)`);
}

async function openPartForm(existing, state) {
  // Adding something you've had before shouldn't mean retyping its brand,
  // model, unit and cost from scratch -- picking one here loads the rest of
  // the sheet from it. Only offered when adding fresh: editing already has
  // its own part to start from, and there's nothing to copy from on the
  // first part ever added.
  const copyFromField =
    !existing && (state.parts || []).length
      ? {
          name: "copyFrom",
          label: "Start from an existing part (optional)",
          type: "select",
          value: "",
          options: [
            { value: "", label: "— start blank —" },
            ...[...state.parts]
              .sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")))
              .map((part) => ({ value: part.id, label: String(part.name || "(unnamed)") })),
          ],
          onChange: (partId, overlay) => fillPartTemplate(overlay, state.parts.find((part) => part.id === partId)),
        }
      : null;

  const values = await openFormModal({
    title: existing ? "Edit part" : "Add a part",
    fields: [
      copyFromField,
      { name: "name", label: "Part or supply", type: "text", value: existing?.name || "", placeholder: "Oil filter" },
      {
        name: "kind",
        label: "What kind of thing is it?",
        type: "select",
        value: existing ? partKind(existing) : "count",
        options: [
          { value: "count", label: "Counted — filters, bulbs, blades" },
          { value: "measure", label: "Measured — oil, coolant, fluids" },
          { value: "tool", label: "Reusable — tools, jack stands" },
        ],
        fireOnOpen: true,
        onChange: (kind, overlay) => applyPartKind(overlay, kind),
      },
      {
        name: "brand",
        label: "Brand (optional)",
        type: "text",
        half: true,
        value: existing?.brand || "",
        placeholder: "Fram",
        suggestions: usedValues(state.parts, "brand"),
      },
      {
        name: "category",
        label: "Category (optional)",
        type: "text",
        half: true,
        value: existing?.category || "",
        placeholder: "Filters",
        suggestions: [...usedValues(state.parts, "category"), ...PART_CATEGORIES].filter(
          (value, index, all) => all.findIndex((other) => other.toLowerCase() === value.toLowerCase()) === index
        ),
      },
      {
        name: "partNumber",
        label: "Part number (optional)",
        type: "text",
        half: true,
        value: existing?.partNumber || "",
        placeholder: "PH7317",
      },
      {
        name: "modelNumber",
        label: "Model (optional)",
        type: "text",
        half: true,
        value: existing?.modelNumber || "",
        placeholder: "XG7317",
      },
      {
        name: "size",
        label: "Size (optional)",
        type: "text",
        half: true,
        value: existing?.size || "",
        placeholder: "5W-30, 22 in",
        suggestions: usedValues(state.parts, "size"),
      },
      {
        name: "vendor",
        label: "Bought from (optional)",
        type: "text",
        half: true,
        value: existing?.vendor || "",
        placeholder: "NAPA",
        suggestions: usedValues(state.parts, "vendor"),
      },
      {
        name: "unit",
        label: "Counted in",
        type: "select",
        half: true,
        value: existing?.unit || "each",
        options: PART_UNITS.map((unit) => ({ value: unit, label: unit })),
        onChange: (_unit, overlay) => applyPartKind(overlay),
      },
      // Only asked when adding: after that the count moves through Use,
      // purchases and Recount, each of which leaves a log entry, rather than
      // being typed over here.
      existing
        ? null
        : {
            name: "quantity",
            label: "On the shelf now",
            type: "number",
            step: "0.01",
            inputmode: "decimal",
            half: true,
            value: "",
            placeholder: "4",
          },
      {
        name: "useUnit",
        label: "Used in (optional)",
        type: "select",
        half: true,
        value: existing?.useUnit || "",
        options: [{ value: "", label: "Same as it comes in" }, ...MEASURE_UNITS.map((unit) => ({ value: unit, label: unit }))],
        onChange: (_unit, overlay) => applyPartKind(overlay),
      },
      {
        name: "unitsPerBuyUnit",
        label: "How much in one (optional)",
        type: "number",
        step: "0.01",
        inputmode: "decimal",
        min: 0,
        half: true,
        value: existing?.unitsPerBuyUnit != null ? String(existing.unitsPerBuyUnit) : "",
        placeholder: "5",
        onChange: (_size, overlay) => applyPartKind(overlay),
      },
      {
        name: "packageName",
        label: "How is it packaged?",
        type: "select",
        half: true,
        value: existing?.packageName || "",
        options: [{ value: "", label: "One at a time" }, ...PACKAGE_NAMES.map((name) => ({ value: name, label: `In a ${name}` }))],
        onChange: (_name, overlay) => applyPartKind(overlay),
      },
      {
        name: "perPackage",
        label: "How many in one",
        type: "number",
        step: "0.01",
        inputmode: "decimal",
        min: 0,
        half: true,
        value: existing?.perPackage != null ? String(existing.perPackage) : "",
        placeholder: "6",
        onChange: (_n, overlay) => applyPartKind(overlay),
      },
      {
        name: "minQuantity",
        label: "Running low at (optional)",
        type: "number",
        step: "0.01",
        inputmode: "decimal",
        min: 0,
        half: true,
        value: existing?.minQuantity != null ? String(existing.minQuantity) : "",
        placeholder: "1",
        hint: "Flags it as running low once the shelf drops to this.",
      },
      {
        name: "unitCost",
        label: "Cost each (optional)",
        type: "number",
        step: "0.01",
        inputmode: "decimal",
        min: 0,
        half: true,
        value: existing && buyPriceCents(existing) ? (buyPriceCents(existing) / 100).toFixed(2) : "",
        placeholder: "8.99",
      },
      {
        name: "fitsVehicleIds",
        label: "Fits",
        type: "checks",
        value: existing?.fitsVehicleIds || [],
        options: (state.vehicles || []).map((vehicle) => ({ value: vehicle.id, label: vehicle.name })),
        hint: "Pick none and it counts as fitting anything — which is what a case of oil or a box of rags is.",
      },
      { name: "notes", label: "Notes (optional)", type: "text", value: existing?.notes || "", placeholder: "Bought two at a time" },
    ].filter(Boolean),
    submitLabel: existing ? "Save changes" : "Add it",
    hint:
      existing && partKind(existing) !== "tool"
        ? `${formatQuantity(existing, physicalQuantity(existing, state))} on the shelf. To change the count, use Recount below.`
        : null,
    secondaryAction: existing
      ? [
          partKind(existing) !== "tool"
            ? { label: "Recount what's on the shelf", onClick: () => openRecountForm(existing, state) }
            : null,
          { label: "View purchase & usage history", look: true, onClick: () => openPartHistory(existing, state) },
        ]
      : null,
    destructive: existing ? { label: "Remove from the parts list" } : null,
    validate: (v) => {
      if (!v.name) return "What is it called?";
      if (v.kind === "tool") return null;
      if (v.quantity && !Number.isFinite(Number(v.quantity))) return "That quantity doesn't look like a number.";
      if (v.packageName && !(Number(v.perPackage) > 0)) return `Say how many ${unitText(2, v.unit || "each")} come in one ${v.packageName}.`;
      if (v.kind !== "measure") return null;
      if (v.useUnit && v.useUnit === v.unit) return "Pick a different unit than it comes in, or leave this blank.";
      if (v.useUnit && !(Number(v.unitsPerBuyUnit) > 0)) return `Say how many ${v.useUnit} are in one ${v.unit}.`;
      return null;
    },
  });
  if (!values) return;

  if (values.__destructive) {
    const confirmed = await openConfirmModal({
      title: "Remove this part?",
      message: `${existing.name} comes off the parts list. Service records that used it are left as they are.`,
      confirmLabel: "Remove",
      danger: true,
    });
    if (!confirmed) return;
    await deleteDoc(doc(db, "parts", existing.id));
    showToast("Removed");
    return;
  }

  // Only what the kind uses is kept: a counted item has no second unit, and a
  // tool has no count, unit or low-stock floor at all.
  const kind = values.kind || "count";
  const measured = kind === "measure" && values.useUnit;
  const payload = {
    name: values.name,
    kind,
    brand: values.brand || null,
    category: values.category || null,
    modelNumber: values.modelNumber || null,
    size: values.size || null,
    vendor: values.vendor || null,
    fitsVehicleIds: values.fitsVehicleIds || [],
    partNumber: values.partNumber || null,
    unit: kind === "tool" ? "each" : values.unit || "each",
    useUnit: measured ? values.useUnit : null,
    unitsPerBuyUnit: measured ? Number(values.unitsPerBuyUnit) : null,
    packageName: kind !== "tool" && values.packageName ? values.packageName : null,
    perPackage: kind !== "tool" && values.packageName ? Number(values.perPackage) : null,
    minQuantity: kind !== "tool" && values.minQuantity ? Number(values.minQuantity) : null,
    // Typed per package when it comes in one; a job is still charged by what
    // the shelf counts.
    unitCostCents: values.unitCost
      ? Math.round(dollarsToCents(values.unitCost) / (kind !== "tool" && values.packageName ? Number(values.perPackage) : 1))
      : null,
    packageCostCents: values.unitCost && kind !== "tool" && values.packageName ? dollarsToCents(values.unitCost) : null,
    notes: values.notes || null,
    updatedAt: serverTimestamp(),
  };

  if (existing) {
    await updateDoc(doc(db, "parts", existing.id), payload);
  } else {
    const quantity = kind !== "tool" && values.quantity ? Number(values.quantity) : 0;
    const ref = await addDoc(collection(db, "parts"), {
      ...payload,
      quantity,
      stockModel: PHYSICAL_STOCK,
      createdAt: serverTimestamp(),
    });
    // What was already on hand is logged as a starting count, not a purchase:
    // it may have been bought years ago, and the purchase log is what was
    // spent. Logged without a second shelf adjustment, since addDoc above
    // already set the quantity.
    if (quantity) await logStock({ id: ref.id, ...payload }, { kind: "start", change: quantity });
  }
  showToast(existing ? "Part updated" : "Added to the shelf");
}

// ---------------------------------------------------------------------------
// Purchases view: every logged purchase, newest first
// ---------------------------------------------------------------------------

function renderPurchasesView() {
  $app.innerHTML = `
    <a class="back-link" href="?parts">&larr; Parts &amp; supplies</a>
    <h1><span class="emoji">🧾</span>Purchases</h1>
    <p class="hint">Every purchase logged from the parts shelf, newest first. Log one from any
    part there to start keeping a record of what you've bought.</p>
    <p class="hint" id="purchases-intro"></p>
    <div id="purchases-list"><p class="loading">Loading…</p></div>
  `;

  // The last RECENT_LOG_DAYS to start with, rather than every purchase ever
  // logged on every visit; "Show older" swaps in the whole log.
  const state = { purchases: [], all: false };
  const listEl = document.getElementById("purchases-list");
  let unsubscribe = () => {};
  const watch = () => {
    unsubscribe();
    unsubscribe = onSnapshot(
      state.all ? collection(db, "purchases") : recentStockLog(),
      (snap) => {
        state.purchases = snap.docs.map((d) => ({ id: d.id, ...d.data() })).filter(isPurchase);
        state.purchases.sort((a, b) => String(b.purchasedOn || "").localeCompare(String(a.purchasedOn || "")));
        drawPurchases(listEl, state);
      },
      (err) => {
        listEl.innerHTML = `<p class="empty">Couldn't load the purchase log.<br /><span class="hint">${escapeHtml(err.message)}</span></p>`;
      }
    );
  };

  $app.addEventListener("click", (event) => {
    const target = event.target.closest("[data-act]");
    if (!target) return;
    if (target.dataset.act === "show-older-purchases") {
      state.all = true;
      watch();
      return;
    }
    Promise.resolve(handlePurchasesAction(target.dataset.act, target.dataset.id, state)).catch(reportActionFailure);
  });
  watch();
}

function drawPurchases(listEl, state) {
  const introEl = document.getElementById("purchases-intro");
  const span = state.all ? "" : ` in the last ${RECENT_LOG_DAYS} days`;
  const older = state.all
    ? ""
    : `<button class="secondary small show-older" data-act="show-older-purchases">Show older purchases</button>`;
  if (!state.purchases.length) {
    introEl.textContent = "";
    listEl.innerHTML = `<p class="empty small">Nothing logged${span}.</p>${older}`;
    return;
  }
  const totalCents = state.purchases.reduce((sum, purchase) => sum + (purchase.totalCents || 0), 0);
  introEl.textContent = `${state.purchases.length} purchase${state.purchases.length === 1 ? "" : "s"}${span}${
    totalCents ? ` · ${formatUSD(totalCents)} total` : ""
  }`;
  listEl.innerHTML = `<div class="list">${state.purchases.map(purchaseRowHtml).join("")}</div>${older}`;
}

function purchaseRowHtml(purchase) {
  const meta = [purchase.vendor ? `from ${purchase.vendor}` : null, purchase.unitCostCents ? `${formatUSD(purchase.unitCostCents)} each` : null]
    .filter(Boolean)
    .join(" · ");
  return `
    <div class="row purchase-row tappable" data-act="edit-purchase" data-id="${purchase.id}">
      <div class="row-main">
        <span class="row-title-text">${escapeHtml(purchase.partName || "Part")}</span>
        <span class="row-meta">${escapeHtml(formatISO(purchase.purchasedOn))}${meta ? ` · ${escapeHtml(meta)}` : ""}</span>
        ${purchase.notes ? `<span class="row-note">${escapeHtml(purchase.notes)}</span>` : ""}
      </div>
      <div class="row-side">
        <span class="part-qty">${escapeHtml(String(purchase.quantity))} ${escapeHtml(purchase.unit || "each")}</span>
        ${purchase.totalCents ? `<span class="row-meta">${escapeHtml(formatUSD(purchase.totalCents))}</span>` : ""}
      </div>
    </div>
  `;
}

function handlePurchasesAction(action, id, state) {
  switch (action) {
    case "edit-purchase": {
      const purchase = state.purchases.find((candidate) => candidate.id === id);
      return purchase ? openEditPurchaseForm(purchase) : null;
    }
    default:
      return null;
  }
}

async function confirmDeletePurchase(purchase) {
  if (!purchase) return;
  const confirmed = await openConfirmModal({
    title: "Delete this purchase?",
    message: `${purchase.quantity} ${purchase.unit || "each"} of ${purchase.partName} comes back off the shelf, and this log entry is gone for good.`,
    confirmLabel: "Delete",
    danger: true,
  });
  if (!confirmed) return false;
  await deletePurchase(purchase);
  showToast("Purchase deleted");
  return true;
}

// What the purchase actually added comes back off -- nothing, for a tool.
function deletePurchase(purchase) {
  return undoStockEntry(purchase);
}

// ---------------------------------------------------------------------------
// New vehicle
// ---------------------------------------------------------------------------

function renderNewVehicleView() {
  $app.innerHTML = `
    <a class="back-link" href="./">&larr; Garage</a>
    <h1><span class="emoji">🚗</span>Add a vehicle</h1>
    <div class="card">
      <form id="new-vehicle-form" class="stacked-form">
        <label for="v-name">Name</label>
        <input id="v-name" type="text" placeholder="e.g. Mom's van" required autofocus autocomplete="off" />
        <div class="form-grid">
          <div class="field field-half">
            <label for="v-year">Year</label>
            <input id="v-year" type="number" inputmode="numeric" placeholder="2019" />
          </div>
          <div class="field field-half">
            <label for="v-make">Make</label>
            <input id="v-make" type="text" placeholder="Honda" autocomplete="off" />
          </div>
          <div class="field field-half">
            <label for="v-model">Model</label>
            <input id="v-model" type="text" placeholder="Odyssey" autocomplete="off" />
          </div>
          <div class="field field-half">
            <label for="v-odo">Odometer today</label>
            <input id="v-odo" type="number" inputmode="numeric" min="0" placeholder="48000" />
          </div>
        </div>
        <p class="hint">Only the name is required — the rest just makes the list easier to read.
        The odometer keeps itself up to date from your fill-ups and service records.</p>
        <button type="submit">Add vehicle</button>
      </form>
    </div>
  `;

  document.getElementById("new-vehicle-form").addEventListener("submit", async (e) => {
    e.preventDefault();
    const name = document.getElementById("v-name").value.trim();
    if (!name) return;
    const odoStr = document.getElementById("v-odo").value;
    const startOdometerMiles = odoStr ? Math.round(Number(odoStr)) : null;
    if (odoStr && (!Number.isFinite(startOdometerMiles) || startOdometerMiles < 0)) {
      await openAlertModal("Please enter a valid odometer reading.");
      return;
    }

    const ref = await addDoc(collection(db, "vehicles"), {
      name,
      year: document.getElementById("v-year").value.trim() || null,
      make: document.getElementById("v-make").value.trim() || null,
      model: document.getElementById("v-model").value.trim() || null,
      startOdometerMiles,
      odometerMiles: startOdometerMiles,
      avgMpg: null,
      lastMpg: null,
      nextService: null,
      createdAt: serverTimestamp(),
    });

    goTo(`?vehicle=${ref.id}`);
  });
}

// ---------------------------------------------------------------------------
// Vehicle view: fuel economy, service, and history for one vehicle
//
// The three live queries (the vehicle, its fill-ups, its services) all feed one
// piece of state and one render pass. Clicks are handled by delegation on the
// container, so a re-render never leaves a dead button behind.
// ---------------------------------------------------------------------------

function renderVehicleView(id) {
  $app.innerHTML = `
    <a class="back-link" href="./">&larr; Garage</a>
    <div id="vehicle-body"><p class="loading">Loading…</p></div>
  `;

  const bodyEl = document.getElementById("vehicle-body");
  const state = {
    id,
    vehicle: null,
    fillups: null,
    services: null,
    // Only used to stock the parts picker and offer suggestions, so rendering
    // doesn't wait on either.
    parts: [],
    serviceNames: [],
    showAllFillups: false,
    // The page is the vehicle's history now, so its service history starts open.
    showHistory: true,
    combineMode: false,
    combineSelected: new Set(),
  };

  bodyEl.addEventListener("click", (event) => {
    const target = event.target.closest("[data-act]");
    if (!target) return;
    Promise.resolve(handleVehicleAction(target.dataset.act, target.dataset.id, state)).catch(reportActionFailure);
  });

  const render = () => {
    if (!state.vehicle || !state.fillups || !state.services) return;
    bodyEl.innerHTML = vehicleBodyHtml(state);
  };

  onSnapshot(doc(db, "vehicles", id), (snap) => {
    if (!snap.exists()) {
      bodyEl.innerHTML = `<div class="card"><p class="empty">This vehicle doesn't exist (maybe it was deleted).</p></div>`;
      state.vehicle = null;
      return;
    }
    state.vehicle = { id: snap.id, ...snap.data() };
    render();
  });

  onSnapshot(collection(db, "vehicles", id, "fillups"), (snap) => {
    state.fillups = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  });

  onSnapshot(collection(db, "vehicles", id, "services"), (snap) => {
    state.services = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    repairDerivedTitles(id, state.services);
    render();
    // Opened directly (a QR code, a bookmark) without passing through the
    // garage screen: the shelf makes its move to physical counting here
    // instead, and what other vehicles' booked jobs have set aside is read
    // once, for what's free. Any count it changes reaches this page through
    // the parts listener below, like any other live update.
    if (!state.swept) {
      state.swept = true;
      ensurePhysicalStock();
      getBookedServices()
        .then((booked) => {
          state.otherBooked = booked.filter((service) => service.vehicleId !== id);
          render();
        })
        .catch((err) => console.warn("Couldn't read what other vehicles have set aside", err));
    }
  });

  onSnapshot(
    collection(db, "parts"),
    (snap) => {
      state.parts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      state.parts.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
      // The service list's own "Needs" line reads the shelf to say what's
      // short, so a shelf change while this page is open has to redraw it.
      render();
    },
    (err) => console.warn("Couldn't read the parts list", err)
  );

  onSnapshot(
    collection(db, "serviceNames"),
    (snap) => {
      state.serviceNames = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    },
    // The list is a nicety here; if it can't be read, the suggestions are
    // just a little shorter.
    (err) => console.warn("Couldn't read the service names list", err)
  );
}

function vehicleBodyHtml(state) {
  const { vehicle } = state;
  const { entries, summary } = computeFuelStats(state.fillups);
  const odometerMiles = currentOdometer(vehicle, state.fillups, state.services);
  const ctx = { odometerMiles, today: new Date(), parts: state.parts || [], setAside: vehicleSetAside(state) };

  const open = openServices(state.services, ctx);
  const history = state.services
    .filter((s) => s.status === "done")
    .sort((a, b) => String(b.servicedOn || "").localeCompare(String(a.servicedOn || "")));

  const subtitle = vehicleSubtitle(vehicle);
  const recent = [...entries].reverse();
  const shown = state.showAllFillups ? recent : recent.slice(0, 5);

  return `
    <div class="card hero">
      <div class="hero-head">
        <div>
          <div class="hero-name">${escapeHtml(vehicle.name)}</div>
          ${subtitle ? `<div class="hero-sub">${escapeHtml(subtitle)}</div>` : ""}
        </div>
        <button class="ghost" data-act="vehicle-menu">More</button>
      </div>
      <div class="hero-figure">
        <span class="hero-mpg">${formatMpg(summary.avgMpg)}</span>
        <span class="hero-unit">avg MPG</span>
      </div>
      <div class="hero-odo">${formatMiles(odometerMiles)} on the odometer</div>
      ${
        summary.excludedCount
          ? `<div class="hero-note">${summary.excludedCount} of ${summary.readingCount} readings left out of these figures — they're marked in the gas log below</div>`
          : ""
      }
      ${summary.mpgSeries.length >= 2 ? mpgChartSvg(summary.mpgSeries, summary.avgMpg) : ""}
    </div>

    <div class="action-row">
      <button class="fuel-btn" data-act="log-fuel">⛽ Log fill-up</button>
    </div>

    ${statsGridHtml(summary, totalServiceCostCents(state.services))}

    <div class="action-row">
      <button class="plan-btn" data-act="open-schedule">🗓️ Service schedule</button>
    </div>

    <div class="section-title row-title">
      <span>Planned &amp; scheduled</span>
    </div>
    ${
      open.length
        ? `<div class="list">${open.map((s) => serviceRowHtml(s, ctx)).join("")}</div>`
        : `<p class="empty small">Nothing planned. Services are planned, scheduled and logged from the
           <a href="./">Garage</a> screen's <strong>🔧 + Service</strong>.</p>`
    }

    ${
      history.length
        ? `<div class="section-title row-title">
             <span>Service history</span>
             <div class="heading-actions">
               ${
                 state.showHistory && history.length > 1
                   ? `<button class="secondary small" data-act="${state.combineMode ? "cancel-combine" : "start-combine"}">${state.combineMode ? "Cancel" : "Combine"}</button>`
                   : ""
               }
               <button class="secondary small" data-act="toggle-history">${state.showHistory ? "Hide" : `Show (${history.length})`}</button>
             </div>
           </div>
           ${
             state.showHistory
               ? `${
                   state.combineMode
                     ? `<p class="hint">Two visits that were really one trip? Pick them and combine into a
                        single record — its costs, parts and photos all come along.</p>`
                     : ""
                 }
                 <div class="list">${history.map((s) => serviceHistoryRowHtml(s, state)).join("")}</div>
                 ${
                   state.combineMode && state.combineSelected.size > 1
                     ? `<button class="secondary full-action" data-act="do-combine">Combine ${state.combineSelected.size} records</button>`
                     : ""
                 }`
               : ""
           }`
        : ""
    }

    <div class="section-title row-title">
      <span>Gas log</span>
      ${
        recent.length > 5
          ? `<button class="secondary small" data-act="toggle-fillups">${
              state.showAllFillups ? "Hide" : `Show (${recent.length})`
            }</button>`
          : ""
      }
    </div>
    ${
      shown.length
        ? `<div class="list">${shown.map((entry) => fillupRowHtml(entry)).join("")}</div>`
        : `<p class="empty small">No fill-ups yet. Log one every time you buy gas — MPG appears once you've filled the tank all the way twice.</p>`
    }
  `;
}

// What's waiting on the service list, most pressing first -- the same order the
// vehicle page shows, so the visit sheet lists the jobs the way you just read
// them.
function openServices(services, ctx) {
  return services.filter((service) => service.status !== "done").sort((a, b) => compareServices(a, b, ctx));
}

function statsGridHtml(summary, serviceCostCents) {
  if (!summary.count) return "";
  // Cost per mile including the shop, not just the pump -- same tracked
  // miles as the fuel-only figure above it, so the two are comparable.
  const costPerMileWithServiceCents =
    summary.trackedMiles > 0 ? (summary.trackedCostCents + serviceCostCents) / summary.trackedMiles : null;
  const totalCostCents = summary.totalCostCents + serviceCostCents;

  const cells = [
    { label: "Last fill-up", value: formatMpg(summary.lastMpg), unit: "MPG" },
    { label: "Best", value: formatMpg(summary.bestMpg), unit: "MPG" },
    { label: "Worst", value: formatMpg(summary.worstMpg), unit: "MPG" },
    {
      label: "Cost per mile",
      value: summary.costPerMileCents !== null ? `${(summary.costPerMileCents).toFixed(1)}¢` : "—",
    },
    { label: "Avg price", value: formatPricePerGallon(summary.avgPriceCents), unit: "/gal" },
    { label: "Fuel total", value: formatUSD(summary.totalCostCents) },
    // A second row, lined up under the fuel-only figures above, that folds
    // service history into each one -- the true cost of keeping the car, not
    // just what went through the pump.
    {
      label: "Cost per mile w/ service",
      value: costPerMileWithServiceCents !== null ? `${costPerMileWithServiceCents.toFixed(1)}¢` : "—",
    },
    { label: "Service total", value: formatUSD(serviceCostCents) },
    { label: "Total w/ service", value: formatUSD(totalCostCents) },
  ];
  return `
    <div class="stat-grid">
      ${cells
        .map(
          (cell) => `
        <div class="stat-cell">
          <span class="stat-value">${escapeHtml(cell.value)}${cell.unit ? `<span class="stat-unit">${escapeHtml(cell.unit)}</span>` : ""}</span>
          <span class="stat-label">${escapeHtml(cell.label)}</span>
        </div>`
        )
        .join("")}
    </div>
  `;
}

// Which stage a service not yet done is at: planned (parts still on the
// shelf) or scheduled (a date, and its parts out of the inventory).
function stageLineHtml(service) {
  const stage = serviceStage(service);
  if (stage === "done") return "";
  const fromShop = service.partsFrom === "shop";
  const text =
    stage === "scheduled"
      ? `Scheduled${fromShop ? " · the shop supplies the parts" : neededBy(service).length ? " · parts out of the inventory" : ""}`
      : `Planned${fromShop ? " · the shop supplies the parts" : ""}`;
  return `<span class="row-meta stage-line ${stage}">${escapeHtml(text)}</span>`;
}

function serviceRowHtml(service, ctx) {
  const status = serviceStatus(service, ctx);
  // The row itself opens the edit sheet (which holds Delete); only the one
  // action you actually came here for gets a button of its own.
  return `
    <div class="row service-row tappable ${status.key}" data-act="edit-service" data-id="${service.id}">
      <div class="row-main">
        <span class="row-title-text">${escapeHtml(service.title)}</span>
        <span class="row-meta">${escapeHtml(dueSummary(service, ctx.odometerMiles))}</span>
        ${service.shop ? `<span class="row-meta">${escapeHtml(service.shop)}</span>` : ""}
        ${service.notes ? `<span class="row-note">${escapeHtml(service.notes)}</span>` : ""}
        ${stageLineHtml(service)}
        ${partsNeededHtml(service, ctx.parts, ctx.setAside)}
        ${photoTagHtml(service)}
      </div>
      <div class="row-side">
        <span class="badge ${status.key}">${escapeHtml(status.label)}</span>
        ${
          serviceStage(service) === "planned"
            ? `<button class="secondary small" data-act="schedule-service" data-id="${service.id}">Schedule</button>`
            : ""
        }
        <button class="approve small" data-act="complete-service" data-id="${service.id}">Mark done</button>
      </div>
    </div>
  `;
}

// The vehicle's own schedule, for pages that don't otherwise load it (the
// vehicle's own body -- where "+ Add service" actually lives -- keeps its
// own state lean and has never needed this collection before). The Schedule
// page's own state already carries it live in `state.schedule`, so that's
// used as-is and nothing is fetched twice; a page without it gets one
// one-off read, cached on state so retyping a few keystrokes doesn't repeat
// it, and re-checked on every call so it hands over the live copy the
// moment one shows up instead.
async function vehicleSchedule(state) {
  if (state.schedule) return state.schedule;
  if (!state.id) return [];
  if (!state._scheduleFetch) {
    state._scheduleFetch = getDocs(collection(db, "vehicles", state.id, "schedule"))
      .then((snap) => snap.docs.map((d) => ({ id: d.id, ...d.data() })))
      .catch(() => []);
  }
  return state._scheduleFetch;
}

// Hands back an onChange for a form's title field that loads a matching
// job's usual parts into `partsFieldName`'s own field, the moment the title
// matches one with parts saved. fillIfEmpty (bindPartsField, ui.js) is what
// actually guards against overwriting parts someone's already picked --
// this only has to find the right kit and hand it over.
//
// Two places a kit can live, checked most-specific first: this vehicle's
// own schedule entry for the job (see the service schedule's own "Parts
// needed" -- a real filter, not a placeholder, for a job that takes a
// different one on every vehicle), then the service name's shared kit,
// which is the only one there is for a job with no per-vehicle schedule
// entry of its own. Same precedence bookScheduleEntry already gives the
// entry's own list over anything else once a job's actually booked --
// this just applies it earlier, while someone's still typing.
function kitAutofill(state, partsFieldName) {
  return async (title, _overlay, controllers) => {
    const wanted = normalizeJob(title);
    const schedule = await vehicleSchedule(state);
    const ownEntry = (schedule || []).find((entry) => normalizeJob(entry.title) === wanted && entry.partsNeeded?.length);
    const kit = ownEntry ? ownEntry.partsNeeded : defaultPartsFor(state.serviceNames || [], title, state.id || null);
    if (kit) controllers.get(partsFieldName)?.fillIfEmpty(kit);
  };
}

// What to offer in the description dropdown: jobs this vehicle has had before,
// most recent first, then anything on its schedule, then the common ones. Its
// own history leads because that's the wording already in use -- offering
// "Oil change" when every past record says "Oil & filter" would slowly split
// one job into two.
function serviceSuggestions(state) {
  const out = [];
  const add = (title) => {
    const value = String(title || "").trim();
    if (!value || out.some((existing) => existing.toLowerCase() === value.toLowerCase())) return;
    out.push(value);
  };

  serviceNameSuggestions(state.serviceNames || [], state.id).forEach(add);
  SERVICE_SUGGESTIONS.forEach(add);
  return out;
}

// Shops carry across the driveway in a way service names don't -- the same
// family takes both cars to the same garage -- so the list is drawn from every
// vehicle, not just this one. The other vehicles are read once and remembered
// while this page is open; this vehicle's own come from live state, so a shop used
// today shows up immediately where it matters most.
let shopsElsewhere = null;
let shopsReading = null;
const SHOPS_WITHIN_MS = 300;

async function knownShops(state) {
  const out = [];
  const add = (value) => {
    const shop = String(value || "").trim();
    if (!shop || out.some((existing) => existing.toLowerCase() === shop.toLowerCase())) return;
    out.push(shop);
  };

  [...(state.services || [])]
    .sort((a, b) => String(b.servicedOn || "").localeCompare(String(a.servicedOn || "")))
    .forEach((record) => add(record.shop));

  // Only suggestions, so a sheet doesn't wait long for them. Still on their
  // way, they're there for the next one.
  if (!shopsElsewhere) {
    shopsReading ||= readShopsElsewhere(state.id).then((shops) => {
      shopsElsewhere = shops;
      shopsReading = null;
    });
    await Promise.race([shopsReading, wait(SHOPS_WITHIN_MS)]);
  }
  (shopsElsewhere || []).forEach(add);
  return out;
}

async function readShopsElsewhere(id) {
  try {
    const vehicles = await getDocs(collection(db, "vehicles"));
    const lists = await Promise.all(
      vehicles.docs
        .filter((vehicle) => vehicle.id !== id)
        .map((vehicle) => getDocs(collection(db, "vehicles", vehicle.id, "services")))
    );
    return lists.flatMap((snap) => snap.docs.map((docSnap) => docSnap.data().shop)).filter(Boolean);
  } catch (err) {
    // Not worth failing the sheet over: the list is just shorter.
    console.warn("Couldn't read shops from the other vehicles", err);
    return [];
  }
}

// Records saved while a visit was named after its first job plus a count get
// that count taken off, once, the next time the vehicle is opened. The history
// worked it out at render time either way, but the stored name is what a
// scheduled follow-up, the garage badge and the suggestions list all show.
const repairedTitles = new Set();

function repairDerivedTitles(vehicleId, services) {
  if (isMember(userId())) return;
  for (const service of services) {
    if (!looksDerived(service.title) || repairedTitles.has(service.id)) continue;
    repairedTitles.add(service.id);
    updateDoc(doc(db, "vehicles", vehicleId, "services", service.id), {
      title: undoDerivedTitle(service.title),
    }).catch((err) => {
      repairedTitles.delete(service.id);
      console.warn("Couldn't tidy up a visit's name", err);
    });
  }
}

// "5 × 0W-20 oil (M1-0W20, from NAPA)" -- the model and vendor come along so
// the record says which one it was, and where to get another. Records written
// before those were kept read as they always did.
const partsSummary = (parts) =>
  parts
    .map((used) => {
      const detail = [used.modelNumber || null, used.size || null, used.vendor ? `from ${used.vendor}` : null]
        .filter(Boolean)
        .join(", ");
      return `${used.quantity} × ${used.name}${detail ? ` (${detail})` : ""}`;
    })
    .join(", ");

// What a job has set aside on the shelf. "Short" means the part is running
// low once every booked job's share is counted -- the same check the shelf
// page and the buy list use -- not whether there's enough for this one job
// in isolation.
function partsNeededHtml(service, parts = [], setAside = null) {
  const needed = service.partsNeeded || [];
  if (!needed.length) return "";

  const short = needed.filter((want) => {
    const part = parts.find((candidate) => candidate.id === want.partId);
    return part && isLowStock(part, setAside);
  });

  return `<span class="row-meta parts-line${short.length ? " short" : ""}">Needs ${escapeHtml(partsSummary(needed))}${
    short.length ? ` — short of ${escapeHtml(short.map((want) => want.name).join(", "))}` : ""
  }</span>`;
}

// A record with receipts says so, without the list having to load any of them.
function photoTagHtml(service) {
  const count = service.photoCount || 0;
  if (!count) return "";
  return `<span class="row-tag photo">📎 ${count} receipt${count === 1 ? "" : "s"}</span>`;
}

function serviceHistoryRowHtml(service, state) {
  const combineMode = state.combineMode;
  const picked = combineMode && state.combineSelected.has(service.id);
  const bits = [
    service.servicedOn ? formatISO(service.servicedOn) : null,
    service.odometerMiles !== null && service.odometerMiles !== undefined
      ? formatMiles(service.odometerMiles)
      : null,
    service.shop || null,
  ].filter(Boolean);

  const items = serviceItems(service);
  // One job reads as it always has. Several are broken out underneath, each
  // with what it cost, since that's the point of entering them separately.
  // Labor gets its own line the same way whenever there's one to show -- the
  // total on the right otherwise wouldn't match what's itemized underneath it.
  const laborLine = service.laborCostCents
    ? `<li><span>Labor</span><span class="item-cost">${escapeHtml(formatUSD(service.laborCostCents))}</span></li>`
    : "";
  const breakdown =
    items.length > 1 || laborLine
      ? `<ul class="item-breakdown">
           ${items
             .map(
               (item) => `
             <li>
               <span>${escapeHtml(item.title)}${item.notes ? `<span class="item-note">${escapeHtml(item.notes)}</span>` : ""}</span>
               <span class="item-cost">${item.costCents ? escapeHtml(formatUSD(item.costCents)) : ""}</span>
             </li>`
             )
             .join("")}
           ${laborLine}
         </ul>`
      : items[0] && items[0].notes
        ? `<span class="row-note">${escapeHtml(items[0].notes)}</span>`
        : "";

  // With several jobs listed underneath, a made-up heading like "Oil change + 2
  // more" only repeats the first line of the list. The visit itself is better
  // identified by when and where it happened, so that becomes the heading.
  const multiple = items.length > 1;
  const heading = multiple && bits.length ? bits.join(" · ") : service.title;

  return `
    <div class="row service-row done tappable ${picked ? "picked" : ""}"
         data-act="${combineMode ? "toggle-combine" : "edit-service"}" data-id="${service.id}">
      ${combineMode ? `<input class="row-check" type="checkbox" tabindex="-1" ${picked ? "checked" : ""} />` : ""}
      <div class="row-main">
        <span class="row-title-text${multiple ? " visit-heading" : ""}">${escapeHtml(heading)}</span>
        ${multiple ? "" : `<span class="row-meta">${escapeHtml(bits.join(" · "))}</span>`}
        ${breakdown}
        ${(service.parts || []).length ? `<span class="row-meta parts-line">Used ${escapeHtml(partsSummary(service.parts))}</span>` : ""}
        ${photoTagHtml(service)}
      </div>
      <div class="row-side">
        ${service.costCents ? `<span class="row-amount">${formatUSD(service.costCents)}</span>` : ""}
      </div>
    </div>
  `;
}

function fillupRowHtml(entry) {
  const excluded = entry.mpg !== null && entry.counted === false;
  const detail = [
    formatGallons(entry.gallons),
    entry.totalCents ? formatUSD(entry.totalCents) : null,
    entry.totalCents ? `${formatPricePerGallon(entry.pricePerGallonCents)}/gal` : null,
    entry.station || null,
  ]
    .filter(Boolean)
    .join(" · ");

  return `
    <div class="row fillup-row tappable" data-act="edit-fillup" data-id="${entry.id}">
      <div class="row-main">
        <span class="row-title-text">${escapeHtml(formatMiles(entry.odometerMiles))}
          <span class="row-date">${escapeHtml(formatISO(entry.filledOn, { withYear: "auto" }))}</span>
        </span>
        <span class="row-meta">${escapeHtml(detail)}</span>
        ${entry.fullTank ? "" : `<span class="row-tag">partial fill</span>`}
        ${excluded ? `<span class="row-tag warn">not counted · ${escapeHtml(entry.excludedReason)}</span>` : ""}
      </div>
      <div class="row-side">
        <span class="row-mpg ${excluded ? "excluded" : ""}">${entry.mpg !== null ? `${formatMpg(entry.mpg)}<span class="stat-unit">MPG</span>` : ""}</span>
      </div>
    </div>
  `;
}

// ---------------------------------------------------------------------------
// Actions
// ---------------------------------------------------------------------------

// Every case returns its promise so the caller can catch. Without that, a
// rejected action is an unhandled rejection: the tap does nothing, no message,
// nothing in the interface to explain it.
function handleVehicleAction(action, id, state) {
  const { vehicle } = state;
  if (!vehicle) return null;
  const odometerMiles = currentOdometer(vehicle, state.fillups, state.services);

  switch (action) {
    case "log-fuel":
      return openFillupForm(state, null);
    case "edit-fillup":
      return openFillupForm(state, state.fillups.find((f) => f.id === id) || null);
    case "log-service":
      return openAddServiceMenu(state, odometerMiles);
    case "open-schedule":
      goTo(`?vehicle=${encodeURIComponent(state.id)}&schedule`);
      return null;
    case "log-visit":
      return openCompletedServiceForm(state, null, odometerMiles, {
        folding: openServices(state.services, { odometerMiles, today: new Date(), parts: state.parts || [] }),
      });
    case "edit-service": {
      const service = state.services.find((s) => s.id === id);
      if (!service) return null;
      return service.status === "done"
        ? openCompletedServiceForm(state, service, odometerMiles)
        : openScheduleServiceForm(state, service, odometerMiles);
    }
    case "complete-service": {
      const service = state.services.find((s) => s.id === id);
      return service ? finishService(state, service) : null;
    }
    case "schedule-service":
      return openScheduleDaySheet(state, [id]);
    case "vehicle-menu":
      return openVehicleMenu(state);
    case "toggle-fillups":
      state.showAllFillups = !state.showAllFillups;
      document.getElementById("vehicle-body").innerHTML = vehicleBodyHtml(state);
      return null;
    case "toggle-history":
      state.showHistory = !state.showHistory;
      // Combine only makes sense with the rows actually on screen to pick
      // from -- hiding them mid-pick exits combine mode rather than leaving
      // it stranded with no visible way back out.
      if (!state.showHistory) {
        state.combineMode = false;
        state.combineSelected = new Set();
      }
      document.getElementById("vehicle-body").innerHTML = vehicleBodyHtml(state);
      return null;
    case "start-combine":
      state.combineMode = true;
      state.showHistory = true;
      state.combineSelected = new Set();
      document.getElementById("vehicle-body").innerHTML = vehicleBodyHtml(state);
      return null;
    case "cancel-combine":
      state.combineMode = false;
      state.combineSelected = new Set();
      document.getElementById("vehicle-body").innerHTML = vehicleBodyHtml(state);
      return null;
    case "toggle-combine":
      if (state.combineSelected.has(id)) state.combineSelected.delete(id);
      else state.combineSelected.add(id);
      document.getElementById("vehicle-body").innerHTML = vehicleBodyHtml(state);
      return null;
    case "do-combine":
      return combineServiceRecords(state, odometerMiles);
    default:
      return null;
  }
}

// Turns two or more already-logged visits into one. Chosen by hand rather
// than guessed at -- there's no reliable signal (same day? same shop?) that a
// separate record wasn't in fact a separate trip -- so this only ever acts on
// records the person picked.
async function combineServiceRecords(state, odometerMiles) {
  const records = state.services.filter((service) => state.combineSelected.has(service.id));
  if (records.length < 2) return;

  // Earliest first: that record keeps its id, its date, and its odometer
  // reading (all now presumed correct for the combined visit), and the rest
  // fold into it. Its own receipt photos need no migrating for the same
  // reason -- they're already filed under the id that's about to hold
  // everything else too.
  const [target, ...combining] = [...records].sort((a, b) =>
    String(a.servicedOn || "").localeCompare(String(b.servicedOn || ""))
  );

  await openCompletedServiceForm(state, target, odometerMiles, { combining });

  state.combineMode = false;
  state.combineSelected = new Set();
  document.getElementById("vehicle-body").innerHTML = vehicleBodyHtml(state);
}

function isPermissionDenied(err) {
  return !!err && (err.code === "permission-denied" || /insufficient permissions/i.test(err.message || ""));
}

// A field that should hold a list, read defensively: a record edited by hand
// in the Firebase console can hold a bare string or nothing at all there.
const asList = (value) => (Array.isArray(value) ? value : []);

// What to say when an action fails. A refusal from the database is worth
// naming, because it has a specific cause and a specific fix.
// ---------------------------------------------------------------------------
// Keeping the connection alive
//
// The SDK holds one connection open and trusts it. On an iPhone or iPad it can
// die silently, above all while the app is put away, and then what's in the
// local copy draws while anything that needs the server waits: vehicles, but
// no "Needs attention". So on every page, and on coming back to the app, the
// server is asked for something small. No answer, though it can be reached
// directly, and the connection is restarted; still none, and the app starts
// once more in the plainer way described where `db` is set up. Anything saved
// offline stays in the local copy, and is sent when the app next opens
// normally.
// ---------------------------------------------------------------------------

const ANSWER_WITHIN_MS = 3000;
const STUCK_AFTER_MS = 15000;
let checking = null;
let restarting = null;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Any answer will do, a refusal included, so it asks for a record that
// doesn't exist. Offline this fails at once, which isn't an answer.
function serverAnswers() {
  return Promise.race([
    getDocFromServer(doc(db, "vehicles", "connection-check")).then(() => true, isPermissionDenied),
    wait(ANSWER_WITHIN_MS).then(() => false),
  ]);
}

function restartConnection() {
  if (!restarting) {
    // Raced, so a restart that itself hangs can't hold up what waits on it.
    restarting = Promise.race([disableNetwork(db).then(() => enableNetwork(db)), wait(ANSWER_WITHIN_MS)])
      .catch((err) => console.warn("Couldn't restart the connection", err))
      .finally(() => {
        restarting = null;
      });
  }
  return restarting;
}

function keepConnected() {
  if (!checking) {
    checking = checkConnection()
      .catch((err) => console.warn("Couldn't check the connection", err))
      .finally(() => {
        checking = null;
      });
  }
  return checking;
}

async function checkConnection() {
  if (await serverAnswers()) return;
  if (document.hidden || !(await databaseReachable())) return;
  await restartConnection();
  if (await serverAnswers()) return;
  if (document.hidden || sessionFlag(SKIP_LOCAL_COPY) || !(await databaseReachable())) return;
  // A sheet someone is filling in isn't worth losing; the next page or the
  // next return to the app checks again.
  if (document.querySelector(".overlay:not(.waiting)") || isNewVehiclePage) return;
  if (setSessionFlag(SKIP_LOCAL_COPY)) location.reload();
}

document.addEventListener("visibilitychange", () => {
  if (!document.hidden) keepConnected();
});

// Whatever the reason, a page still on "Loading…" long after it should have
// drawn says so and offers a reload, since a home-screen app has no reload
// button of its own.
function offerReloadIfStuck(page) {
  setTimeout(() => {
    if (!page.isConnected) return;
    for (const el of [...page.querySelectorAll(".loading")].filter((candidate) => candidate.offsetParent)) {
      const holder = el.parentElement;
      holder.innerHTML = `<p class="empty">This is taking longer than it should.<br />
      <span class="hint">Check your connection. If it keeps happening, close the app fully and open it again.</span></p>
      <div class="action-row"><button type="button" class="secondary" data-reload>Reload</button></div>`;
      holder.querySelector("[data-reload]").addEventListener("click", () => location.reload());
    }
  }, STUCK_AFTER_MS);
}

const DIRECT_READ_MS = 5000;

// What the database says to a plain, unsigned request: 200 while it's open to
// anyone, 403 once it's locked to the family login, null if out of reach.
async function askDatabase() {
  const url = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/(default)/documents/vehicles?pageSize=1&key=${firebaseConfig.apiKey}`;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), DIRECT_READ_MS);
  try {
    return (await fetch(url, { cache: "no-store", signal: abort.signal })).status;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

const databaseReachable = async () => [200, 403].includes(await askDatabase());

// Remembered until the app is closed. Storage can be blocked altogether.
function sessionFlag(name) {
  try {
    return sessionStorage.getItem(name) === "1";
  } catch {
    return false;
  }
}

function setSessionFlag(name) {
  try {
    sessionStorage.setItem(name, "1");
    return true;
  } catch {
    return false;
  }
}

function reportActionFailure(err) {
  if (err instanceof Dropped) return undefined;
  console.error(err);
  return openAlertModal(
    isPermissionDenied(err)
      ? "The database refused that. Publish firestore.rules from this repo in your Firebase console, then try again."
      : `Something went wrong: ${err && err.message ? err.message : err}`
  );
}

// The odometer is whatever the highest reading anywhere is: the number entered
// when the vehicle was added, or any fill-up or completed service since.
function currentOdometer(vehicle, fillups, services) {
  const readings = [
    vehicle.startOdometerMiles,
    ...fillups.map((f) => f.odometerMiles),
    ...services.map((s) => s.odometerMiles),
  ].filter((n) => typeof n === "number" && Number.isFinite(n));
  return readings.length ? Math.max(...readings) : null;
}

// ---------------------------------------------------------------------------
// Sending in for approval
//
// A login that isn't the owner's fills in the same sheets, but saving one
// puts it in `submissions` rather than on the vehicle, where nothing counts
// it. Approving one puts its sheet through the ordinary saving below, as the
// owner. `review` is the submission a sheet was opened from: as it was sent
// (`asIs`), to be fixed first, or by its sender, to change it.
// ---------------------------------------------------------------------------

// What someone who isn't the owner can press. Anything else that acts on a
// record is hidden, and firestore.rules would refuse it.
const MEMBER_ACTS = [
  "log-fuel", "garage-fillup", "edit-fillup", "history-fillup",
  "garage-service", "log-service", "open-service", "edit-service", "history-service", "complete-service", "done-open", "already-done",
  "edit-part", "edit-plan", "open-schedule", "view-purchases", "vehicle-menu", "open-submission",
  "toggle-name", "toggle-later", "toggle-not-due", "service-schedule", "toggle-history", "toggle-fillups", "show-older-purchases", "service-vehicle",
  "filter-category", "filter-vehicle", "filter-low", "history-vehicle", "history-kind", "history-more",
];

function limitToMember(limited) {
  lockForms(limited);
  document.body.classList.toggle("member", limited);
  if (!limited || document.getElementById("member-style")) return;
  const style = document.createElement("style");
  style.id = "member-style";
  const allowed = MEMBER_ACTS.map((act) => `[data-act="${act}"]`).join(", ");
  style.textContent = `body.member :is(button[data-act]:not(.att-row, ${allowed}), [data-buy], [data-undo], a[href="?new"]) { display: none !important; }
    body.member .att-actions:not(:has(${allowed})) { display: none; }`;
  document.head.appendChild(style);
}

// Rows can't be hidden, only made to do nothing.
document.addEventListener(
  "click",
  (event) => {
    const target = document.body.classList.contains("member") && event.target.closest("[data-act]");
    if (target && !MEMBER_ACTS.includes(target.dataset.act)) event.stopPropagation();
  },
  true
);

async function fillInOrReview(review, form) {
  const sending = isMember(userId());
  if (!review) return openFormModal({ ...form, ...(sending ? { canSave: true, destructive: null, submitLabel: "Send for approval" } : {}) });
  // Approving it as it stands still has to pass what the sheet itself checks:
  // the shelf may have changed since, and an odd mileage gets a second look.
  const notice = review.asIs && form.validate ? form.validate(review.values) : null;
  if (review.asIs && !notice) return review.values;
  const draft = review.values.photos ? { ...review.values, photos: review.values.photos.items } : review.values;
  return openFormModal({ ...form, draft, notice, canSave: true, destructive: null, submitLabel: sending ? "Send again" : "Approve" });
}

async function sendForApproval(state, kind, existing, values, review) {
  const { photos, ...sheet } = values;
  const items = photos?.items || [];
  const added = items.filter((photo) => !photo.id && !photo.sentId);
  const kept = new Set(items.map((photo) => photo.sentId).filter(Boolean));
  const fields = {
    values: JSON.parse(JSON.stringify(sheet)),
    title: submissionTitle(kind, sheet),
    on: submissionDate(kind, sheet),
    status: "waiting",
    note: null,
    photoCount: kept.size + added.length,
  };
  let id = review?.id;
  if (id) {
    for (const photo of review.values.photos?.items || []) {
      if (photo.sentId && !kept.has(photo.sentId)) await deleteDoc(doc(db, "submissions", id, "photos", photo.sentId));
    }
    await updateDoc(doc(db, "submissions", id), { ...fields, timesSent: increment(1) });
  } else {
    id = (
      await addDoc(collection(db, "submissions"), {
        ...fields,
        kind,
        vehicleId: state.id,
        vehicleName: state.vehicle.name,
        recordId: existing?.id || null,
        finishes: kind === "done" && !!existing && existing.status !== "done",
        by: userId(),
        byEmail: userEmail(),
        timesSent: 1,
        createdAt: serverTimestamp(),
      })
    ).id;
  }
  for (const photo of added) {
    await addDoc(collection(db, "submissions", id, "photos"), {
      dataUrl: photo.dataUrl,
      width: photo.width ?? null,
      height: photo.height ?? null,
      bytes: photo.bytes ?? null,
      addedOn: new Date().toISOString(),
    });
  }
  showToast("Sent for approval");
  return false;
}

async function loadSentPhotos(id) {
  const snap = await getDocs(collection(db, "submissions", id, "photos"));
  return snap.docs
    .map((d) => ({ sentId: d.id, ...d.data() }))
    .sort((a, b) => String(a.addedOn || "").localeCompare(String(b.addedOn || "")));
}

async function clearSubmission(id) {
  const photos = await getDocs(collection(db, "submissions", id, "photos")).catch(() => ({ docs: [] }));
  await Promise.all(photos.docs.map((d) => deleteDoc(doc(db, "submissions", id, "photos", d.id))));
  await deleteDoc(doc(db, "submissions", id));
}

// The owner sees everything waiting; anyone else, what they sent.
function watchSubmissions(section) {
  const sending = isMember(userId());
  let rows = [];
  onSnapshot(
    collection(db, "submissions"),
    (snap) => {
      rows = snap.docs
        .map((d) => ({ id: d.id, ...d.data() }))
        .filter((row) => (sending ? row.by === userId() : row.status === "waiting"))
        .sort((a, b) => String(a.on || "").localeCompare(String(b.on || "")));
      section.hidden = !rows.length;
      section.innerHTML = `
        <h2>${sending ? "Sent for approval" : "Waiting for your approval"}</h2>
        <div class="list">${rows
          .map((row) => {
            const declined = row.status === "declined";
            const about = [row.vehicleName, row.on ? formatISO(row.on, { withYear: "auto" }) : null, sending ? null : `from ${senderName(row.byEmail)}`];
            return `
              <div class="att-item"><button class="att-row" data-act="open-submission" data-id="${escapeHtml(row.id)}">
                <span class="row-main">
                  <span class="row-title-text">${escapeHtml(submissionLine(row))}</span>
                  <span class="row-meta">${escapeHtml(about.filter(Boolean).join(" · "))}</span>
                  ${declined && row.note ? `<span class="row-meta">${escapeHtml(row.note)}</span>` : ""}
                </span>
                <span class="badge ${declined ? "overdue" : "soon"}">${declined ? "Declined" : "Waiting"}</span>
              </button></div>`;
          })
          .join("")}</div>`;
    },
    // Before the rules that go with it are published there's nothing to show.
    (err) => console.warn("Couldn't read what's waiting for approval", err)
  );
  section.addEventListener("click", (event) => {
    const row = rows.find((candidate) => candidate.id === event.target.closest("[data-act='open-submission']")?.dataset.id);
    if (row) openSubmission(row).catch(reportActionFailure);
  });
}

async function openSubmission(row) {
  const sending = isMember(userId());
  const [ws, photos] = await whileOpening(Promise.all([readVehicleWorkspace(row.vehicleId), loadSentPhotos(row.id)]));
  const record = row.recordId ? (row.kind === "fillup" ? ws.fillups : ws.services).find((candidate) => candidate.id === row.recordId) || null : null;
  const gone = !!row.recordId && !record;
  const facts = submissionFacts(row, record);
  const choice = await new Promise((resolve) => {
    const overlay = buildModal(
      `
        <h2>${escapeHtml(submissionLine(row))}</h2>
        <p class="hint">${escapeHtml([row.vehicleName, sending ? null : `from ${senderName(row.byEmail)}`].filter(Boolean).join(" · "))}</p>
        ${row.status === "declined" ? `<p class="form-error">Declined${row.note ? `: ${escapeHtml(row.note)}` : "."}</p>` : ""}
        ${gone ? `<p class="form-error">The record this changes has been deleted.</p>` : ""}
        <dl class="facts">${facts
          .map(({ label, text, was }) => `<dt>${escapeHtml(label)}</dt><dd>${was === undefined ? "" : `<s>${escapeHtml(was)}</s> `}<b>${escapeHtml(text)}</b></dd>`)
          .join("")}</dl>
        ${facts.length || photos.length ? "" : `<p class="hint">Nothing in it is different from the record now.</p>`}
        ${photos.length ? `<div class="photo-strip">${photos.map((photo, index) => `<a class="photo-thumb" href="${escapeHtml(photo.dataUrl)}" data-photo="${index}"><img src="${escapeHtml(photo.dataUrl)}" alt="Receipt ${index + 1}" /></a>`).join("")}</div>` : ""}
        <div class="modal-actions">
          ${
            sending
              ? `<button class="secondary" data-choice="withdraw">${row.status === "declined" ? "Remove" : "Withdraw"}</button>${gone ? "" : `<button data-choice="fix">Change it</button>`}`
              : `<button class="secondary" data-choice="decline">Decline</button>${gone ? "" : `<button data-choice="approve">Approve</button>`}`
          }
        </div>
        ${sending || gone ? "" : `<button class="link-plain" data-choice="fix">Fix something first</button>`}
        <button class="link-plain" data-choice="">Close</button>
      `,
      { onDismiss: () => resolve("") }
    );
    overlay.addEventListener("click", (event) => {
      const photo = event.target.closest("[data-photo]");
      if (photo) {
        event.preventDefault();
        openPhotoViewer(photos[Number(photo.dataset.photo)]);
        return;
      }
      const button = event.target.closest("[data-choice]");
      if (!button) return;
      overlay.remove();
      resolve(button.dataset.choice);
    });
  });
  if (!choice) return;

  // It may have been sent again, or dealt with on another device, meanwhile.
  const now = await getDoc(doc(db, "submissions", row.id));
  if (!now.exists()) return showToast("That one's already been dealt with");
  if ((now.data().timesSent || 1) !== (row.timesSent || 1)) {
    await openAlertModal("This was changed while you had it open. Here's how it is now.");
    return openSubmission({ id: row.id, ...now.data() });
  }

  if (choice === "withdraw") {
    await clearSubmission(row.id);
    showToast(row.status === "declined" ? "Removed" : "Withdrawn");
    return;
  }
  if (choice === "decline") {
    const answer = await openFormModal({
      title: "Decline this?",
      hint: `${senderName(row.byEmail)} can fix it and send it again.`,
      fields: [{ name: "note", label: "Why (optional)", type: "text", value: "", placeholder: "Wrong vehicle" }],
      submitLabel: "Decline",
    });
    if (!answer) return;
    await updateDoc(doc(db, "submissions", row.id), { status: "declined", note: answer.note || null });
    showToast("Declined");
    return;
  }

  const review = { id: row.id, values: row.values, asIs: choice === "approve" };
  if (row.kind === "fillup") await openFillupForm(ws, record, review);
  else if (row.kind === "plan") await openScheduleServiceForm(ws, record, ws.odometerMiles, { review });
  else await openCompletedServiceForm(ws, record, ws.odometerMiles, { completing: !!record && record.status !== "done", review });
}

// For a form's validate: the first Save shows the doubt in place, and the same
// thing saved again goes through -- odd isn't always wrong.
function secondLook() {
  let shown = null;
  return (doubt) => {
    if (!doubt || doubt === shown) return null;
    shown = doubt;
    return `${doubt} Fix it, or save again to keep it.`;
  };
}

function mileageQuestion(on, miles, fillups) {
  const doubt = mileageDoubt(on, miles, fillups);
  if (!doubt) return null;
  const { low, high } = doubt;
  const range =
    low !== null && high !== null
      ? `between ${formatMiles(low)} and ${formatMiles(high)}`
      : low !== null
        ? `at least ${formatMiles(low)}`
        : `no more than ${formatMiles(high)}`;
  return `Your fill-ups put the odometer ${range} on ${formatISO(on, { withYear: "auto" })}, not ${formatMiles(miles)}.`;
}

async function openFillupForm(state, existing, review = null) {
  const odometerMiles = currentOdometer(state.vehicle, state.fillups, state.services);
  // Only fill-ups that produce an MPG reading can be counted or not, so the
  // toggle appears for those and stays out of the way otherwise.
  const reading = existing ? computeFuelStats(state.fillups).entries.find((e) => e.id === existing.id) : null;
  const hasReading = !!reading && reading.mpg !== null;
  const draft = existing
    ? {
        odometer: String(existing.odometerMiles ?? ""),
        gallons: String(existing.gallons ?? ""),
        total: existing.totalCents ? (existing.totalCents / 100).toFixed(2) : "",
        fullTank: existing.fullTank !== false,
        filledOn: existing.filledOn || todayISO(),
        station: existing.station || "",
      }
    : { odometer: "", gallons: "", total: "", fullTank: true, filledOn: todayISO(), station: "" };

  const values = await openFillupFormWith(draft, odometerMiles, !!existing, hasReading ? reading : null, state.fillups.filter((f) => f.id !== existing?.id), review);
  if (!values) return;
  if (values.__destructive) {
    await deleteFillup(state, existing.id);
    return;
  }
  if (isMember(userId())) return sendForApproval(state, "fillup", existing, values, review);

  const payload = {
    odometerMiles: Math.round(Number(values.odometer)),
    gallons: Number(values.gallons),
    totalCents: values.total ? dollarsToCents(values.total) : 0,
    fullTank: values.fullTank,
    filledOn: values.filledOn,
    station: values.station || null,
  };

  if (hasReading) {
    // Store an explicit choice only where it actually overrides what the app
    // would have decided; otherwise leave it on automatic.
    payload.countTowardMpg = values.countMpg
      ? (wouldAutoExclude(state, existing.id) ? true : null)
      : false;
  }

  if (existing) {
    await updateDoc(doc(db, "vehicles", state.id, "fillups", existing.id), payload);
  } else {
    await addDoc(collection(db, "vehicles", state.id, "fillups"), {
      ...payload,
      createdAt: serverTimestamp(),
    });
  }
  if (review) await clearSubmission(review.id);
  await recomputeSummary(state.id);
  showToast(existing ? "Fill-up updated" : "Fill-up logged");
}

// Asks what the outlier check would say about this reading on its own merits,
// ignoring any choice already made about it.
function wouldAutoExclude(state, id) {
  const fillups = state.fillups.map((f) => (f.id === id ? { ...f, countTowardMpg: null } : f));
  const entry = computeFuelStats(fillups).entries.find((e) => e.id === id);
  return !!entry && entry.mpg !== null && entry.counted === false;
}

// Split out so a rejected odometer sanity-check can reopen the sheet with what
// was already typed instead of making someone enter it all again.
async function openFillupFormWith(draft, odometerMiles, isEdit, reading = null, others = [], review = null) {
  const ask = secondLook();
  // One from before the latest fill-up is judged by the ones around it.
  const isOlder = (on) => others.some((f) => f.filledOn > on);
  const values = await fillInOrReview(review, {
    title: isEdit ? "Edit fill-up" : "Log fill-up",
    fields: [
      {
        name: "odometer",
        label: "Odometer (mi)",
        type: "number",
        inputmode: "numeric",
        min: 0,
        half: true,
        value: draft.odometer,
        placeholder: odometerMiles !== null ? String(odometerMiles) : "48210",
      },
      {
        name: "filledOn",
        label: "Date",
        type: "date",
        half: true,
        value: draft.filledOn,
      },
      {
        name: "gallons",
        label: "Gallons",
        type: "number",
        step: "0.001",
        inputmode: "decimal",
        min: 0,
        half: true,
        value: draft.gallons,
        placeholder: "12.483",
      },
      {
        name: "total",
        label: "Total cost",
        type: "number",
        step: "0.01",
        inputmode: "decimal",
        min: 0,
        half: true,
        value: draft.total,
        placeholder: "41.24",
      },
      { name: "station", label: "Station (optional)", type: "text", value: draft.station, placeholder: "Costco on Main" },
      {
        name: "fullTank",
        label: "Filled the tank all the way",
        type: "checkbox",
        value: draft.fullTank,
        hint: "MPG is measured between full tanks. Leave this off for a partial fill and its gallons roll into the next full one.",
      },
      ...(reading
        ? [
            {
              name: "countMpg",
              label: `Count this ${formatMpg(reading.mpg)} MPG toward your averages`,
              type: "checkbox",
              value: reading.counted,
              hint: reading.counted
                ? "Untick to leave this reading out of the average, best and worst."
                : `Left out: ${reading.excludedReason}. Tick to count it anyway.`,
            },
          ]
        : []),
    ],
    submitLabel: isEdit ? "Save changes" : "Log fill-up",
    destructive: isEdit ? { label: "Delete this fill-up" } : null,
    validate: (v) => {
      const odo = Number(v.odometer);
      if (!v.odometer || !Number.isFinite(odo) || odo < 0) return "Enter the odometer reading.";
      const gallons = Number(v.gallons);
      if (!v.gallons || !Number.isFinite(gallons) || gallons <= 0) return "Enter how many gallons you put in.";
      if (v.total && Number.isNaN(dollarsToCents(v.total))) return "That total doesn't look like an amount.";
      if (!v.filledOn) return "Pick the date you filled up.";
      const price = priceDoubt(gallons, v.total ? dollarsToCents(v.total) : 0);
      return ask(
        price
          ? `That works out to ${formatPricePerGallon(price)} a gallon.`
          : (isEdit || isOlder(v.filledOn)) && (v.filledOn !== draft.filledOn || String(v.odometer) !== String(draft.odometer))
            ? mileageQuestion(v.filledOn, Math.round(odo), others)
            : null
      );
    },
  });
  if (!values || values.__destructive) return values;

  // Typos here quietly wreck every MPG figure after them, so a reading that
  // goes backwards gets a second look rather than a silent save.
  if (!isEdit && !isOlder(values.filledOn) && odometerMiles !== null && Number(values.odometer) < odometerMiles) {
    const ok = await openConfirmModal({
      title: "Odometer went backwards",
      message: `You entered ${formatMiles(Number(values.odometer))}, which is below the highest reading on record (${formatMiles(odometerMiles)}). Save it anyway?`,
      confirmLabel: "Save anyway",
    });
    if (!ok) {
      return openFillupFormWith({ ...values, fullTank: values.fullTank }, odometerMiles, isEdit, reading, others, review && { ...review, values, asIs: false });
    }
  }
  return values;
}

async function deleteFillup(state, id) {
  const ok = await openConfirmModal({
    title: "Delete fill-up?",
    message: "This removes it from the gas log and recalculates the MPG around it.",
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  await deleteDoc(doc(db, "vehicles", state.id, "fillups", id));
  await recomputeSummary(state.id);
}

function openAddServiceMenu(state, odometerMiles) {
  openPickerModal({
    title: "Add service",
    options: [
      { value: "schedule", label: "📅 Schedule something coming up" },
      { value: "done", label: "✅ Log service already done" },
    ],
  }).then((choice) => {
    if (choice === "schedule") openScheduleServiceForm(state, null, odometerMiles);
    else if (choice === "done") openCompletedServiceForm(state, null, odometerMiles);
  });
}

// Editing one already-scheduled job keeps its own name field -- there's only
// ever one title to change. Adding new ones offers a line per job instead, so
// a whole visit's worth (inspection, wipers, cabin filter, all due at once)
// can be booked in one pass, sharing the date, mileage, shop, parts and notes
// below. Parts entered here land on the first job listed, not every one of
// them -- one shared field, one reservation off the shelf; putting the same
// list on several new jobs would take it off the shelf several times over for
// what's really one intended pick. Add parts to any other job afterward by
// editing it on its own.
// Planning and scheduling share one sheet, since a service moves from one to
// the other: planned, it's an intention and its parts stay on the shelf;
// scheduled, it has a date and its parts come out of the inventory. `stage`
// opens it at one or the other (a Schedule button opens a planned job at
// "scheduled").
async function openScheduleServiceForm(state, existing, odometerMiles, { stage = null, review = null } = {}) {
  const catalogue = partsCatalogue(state, existing);
  const startStage = stage || (existing ? serviceStage(existing) : "planned");
  const values = await fillInOrReview(review, {
    title: existing ? (startStage === "scheduled" ? "Schedule service" : "Edit planned service") : "Plan a service",
    hint: existing
      ? "Planned leaves the parts on the shelf. Scheduled needs a date and takes them out of the inventory."
      : "Planned leaves the parts on the shelf. Scheduled needs a date and takes them out of the inventory. Add a line for each job done at the same time.",
    fields: [
      existing
        ? {
            name: "title",
            label: "Service",
            type: "text",
            value: existing.title || "",
            placeholder: "Oil change",
            suggestions: serviceSuggestions(state),
            onChange: kitAutofill(state, "partsNeeded"),
          }
        : {
            name: "titles",
            label: "Services",
            type: "list",
            titlesOnly: true,
            itemPlaceholder: "Oil change",
            addLabel: "+ Add another job",
            value: [],
            suggestions: serviceSuggestions(state),
            onChange: kitAutofill(state, "partsNeeded"),
          },
      {
        name: "stage",
        label: "Stage",
        type: "select",
        value: startStage,
        options: [
          { value: "planned", label: "Planned — parts stay on the shelf" },
          { value: "scheduled", label: "Scheduled — has a date; parts come out" },
        ],
      },
      {
        name: "partsFrom",
        label: "Parts from",
        type: "select",
        value: existing?.partsFrom === "shop" ? "shop" : "shelf",
        options: [
          { value: "shelf", label: "My shelf" },
          { value: "shop", label: "The shop supplies them" },
        ],
        hint: "A shop that supplies its own parts never touches your inventory.",
      },
      { name: "dueOn", label: "Date", type: "date", half: true, value: existing?.dueOn || "" },
      {
        name: "dueOdometer",
        label: "Due at (mi)",
        type: "number",
        inputmode: "numeric",
        min: 0,
        half: true,
        value: existing?.dueOdometerMiles != null ? String(existing.dueOdometerMiles) : "",
        placeholder: odometerMiles !== null ? String(odometerMiles + 5000) : "53000",
      },
      {
        name: "shop",
        label: "Shop (optional)",
        type: "text",
        value: existing?.shop || "",
        placeholder: "Dave's Auto",
        suggestions: await knownShops(state),
      },
      {
        name: "partsNeeded",
        label: "Parts needed (optional)",
        type: "parts",
        value: existing?.partsNeeded || [],
        catalogue,
        vehicleId: state.id,
        // Several jobs booked at once: each part says which one it's for.
        appliesTo: existing ? undefined : "titles",
        hint: existing
          ? "Planned, these stay on the shelf. Scheduled, they come out of the inventory until the job's done."
          : "Planned, these stay on the shelf. Scheduled, they come out of the inventory. More than one job above? Pick which job each part is for.",
      },
      { name: "notes", label: "Notes (optional)", type: "textarea", value: existing?.notes || "" },
    ],
    submitLabel: existing ? "Save changes" : "Save",
    destructive: existing ? { label: "Delete this service" } : null,
    validate: (v) => {
      const titled = existing ? !!v.title : (v.titles || []).some((item) => item.title);
      if (!titled) return "What service is it?";
      if (v.dueOdometer && !Number.isFinite(Number(v.dueOdometer))) return "That mileage doesn't look right.";
      if (v.stage === "scheduled") {
        if (!v.dueOn) return "Scheduling it needs a date. Without one, keep it planned.";
        if (v.partsFrom !== "shop") {
          const short = shortForScheduling(catalogue, v.partsNeeded);
          if (short.length) {
            return `Not enough on the shelf to schedule it: ${short.join(", ")}. Buy them first, keep it planned, or have the shop supply them.`;
          }
        }
      }
      return null;
    },
  });
  if (!values) return;
  if (values.__destructive) {
    await deleteService(state, existing.id);
    return;
  }

  if (isMember(userId())) return sendForApproval(state, "plan", existing, values, review);

  const scheduling = values.stage === "scheduled";
  const shared = {
    status: "scheduled",
    committed: scheduling,
    partsFrom: values.partsFrom === "shop" ? "shop" : "shelf",
    dueOn: values.dueOn || null,
    dueOdometerMiles: values.dueOdometer ? Math.round(Number(values.dueOdometer)) : null,
    shop: values.shop || null,
    notes: values.notes || null,
    // The old way's marker, retired: takenFor now says what a job has taken.
    reserved: false,
  };

  if (existing) {
    const partsNeeded = values.partsNeeded || [];
    // The shelf moves by the difference between what the job had taken and
    // what it takes now: scheduling takes its parts out, going back to
    // planned (or to the shop's parts) puts them back, and a planned job
    // moves nothing.
    await ensurePhysicalStock();
    const before = takenFor(existing);
    const updated = { ...existing, ...shared, title: values.title, partsNeeded };
    await updateDoc(doc(db, "vehicles", state.id, "services", existing.id), {
      ...shared,
      title: values.title,
      partsNeeded,
    });
    await applyPartUsage(before, takenFor(updated), { vehicleId: state.id, title: values.title });
    showToast(scheduling ? "Service scheduled" : "Service updated");
  } else {
    const titles = (values.titles || []).map((item) => item.title).filter(Boolean);
    // Each job gets the parts picked for it; a part with no job picked goes
    // on the first one, as everything used to.
    const needed = values.partsNeeded || [];
    const partsFor = (title, index) =>
      needed.filter((part) => {
        const match = titles.findIndex((t) => part.forJob && normalizeJob(t) === normalizeJob(part.forJob));
        return match === -1 ? index === 0 : match === index;
      });
    await Promise.all(
      titles.map((title, index) =>
        addDoc(collection(db, "vehicles", state.id, "services"), {
          ...shared,
          title,
          partsNeeded: partsFor(title, index),
          servicedOn: null,
          odometerMiles: null,
          costCents: null,
          parts: null,
          repeatMiles: null,
          repeatMonths: null,
          createdAt: serverTimestamp(),
        })
      )
    );
    // Scheduled from the start: its parts come out now.
    if (scheduling && shared.partsFrom === "shelf") {
      for (const [index, title] of titles.entries()) {
        const parts = partsFor(title, index);
        if (parts.length) await applyPartUsage([], parts, { vehicleId: state.id, title });
      }
    }
    const what = scheduling ? "scheduled" : "planned";
    showToast(titles.length > 1 ? `${titles.length} services ${what}` : `Service ${what}`);
  }
  if (review) await clearSubmission(review.id);
  await recomputeSummary(state.id);
}

// `folding` is a list of scheduled records being logged as one trip to the
// shop: the sheet opens with a line per job, the parts those jobs said they'd
// need, and their shop if they all name the same one. The records themselves
// come off the list once the visit is saved, and only for the jobs that were
// still on the sheet when it was -- taking a line off is how you say you didn't
// have that one done after all.
//
// `combining` is different: a list of already-done records the person picked
// by hand to merge into `existing`. Everything about them -- their items,
// their parts, their photos -- moves onto `existing` unconditionally, and they
// are then deleted. Unlike folding there's no partial-match safety valve:
// picking records to combine is already the deliberate step, so there's
// nothing left to second-guess once the sheet opens.
//
// `attaching` adds jobs to `existing`, a visit already logged: open records,
// which come off the list the way folded ones do, or a job straight off the
// schedule. The visit keeps everything it had.
async function openCompletedServiceForm(state, existing, odometerMiles, { completing = false, folding = null, combining = null, preset = null, attaching = null, review = null } = {}) {
  if (attaching) {
    folding = attaching.records;
    preset = attaching.preset;
  }
  const isEditingDone = existing && existing.status === "done";
  const [{ photos: existingPhotos, error: photoError }, shops, combiningPhotos] = await whileOpening(Promise.all([
    existing ? loadServicePhotos(state.id, existing.id) : { photos: [], error: null },
    knownShops(state),
    combining || attaching ? Promise.all((combining || folding).map((record) => loadServicePhotos(state.id, record.id))) : [],
  ]));
  // Photos already on a record being merged in read as if they were already on
  // this one -- stripped of their old id, so saving writes them fresh under
  // this record instead of trying to update someone else's document.
  const mergedPhotos = combining || attaching
    ? [...existingPhotos, ...combiningPhotos.flatMap((loaded) => loaded.photos).map(({ id, ...rest }) => rest)]
    : existingPhotos;
  const laborCentsSoFar = combining
    ? (existing?.laborCostCents || 0) + combining.reduce((sum, record) => sum + (record.laborCostCents || 0), 0)
    : folding
      ? folding.reduce((sum, record) => sum + (record.laborCostCents || 0), existing?.laborCostCents || 0)
      : existing?.laborCostCents || 0;
  // What joins the visit: its jobs, less any it already lists, and the parts
  // those jobs take -- but not a part it already lists for the same job.
  const already = new Set(attaching ? serviceItems(existing).map((item) => normalizeJob(item.title)) : []);
  const isNew = (title) => !already.has(normalizeJob(title));
  const newItems = !attaching
    ? []
    : preset
      ? [{ title: preset.title, costCents: null, notes: null }].filter((item) => isNew(item.title))
      : folding.flatMap((record) => serviceItems(record)).filter((item) => isNew(item.title));
  const newParts = !attaching
    ? []
    : preset
      ? existing.partsFrom === "shop" || !isNew(preset.title)
        ? []
        : preset.partsNeeded.map((need) => ({ ...need, forJob: need.forJob || preset.title }))
      : partsNeededAcross(folding).filter((need) => isNew(need.forJob) || !asList(existing.parts).some((used) => used.partId === need.partId));
  // With no parts of its own, the visit goes by where the new jobs' came from.
  const attachedFrom =
    attaching && !asList(existing.parts).length && newParts.length && !preset
      ? folding.some((record) => record.partsFrom === "shop")
        ? "shop"
        : "shelf"
      : existing?.partsFrom;
  // What was sent with it joins what's on the record already.
  const sentPhotos = review ? await loadSentPhotos(review.id) : [];
  if (review) review = { ...review, values: { ...review.values, photos: { items: [...mergedPhotos, ...sentPhotos], removedIds: [] } } };
  const ask = secondLook();
  const values = await fillInOrReview(review, {
    title: attaching
      ? "Add to this visit"
      : combining
      ? "Combine into one visit"
      : folding
        ? "Log these as one visit"
        : completing
        ? "Mark service done"
        : isEditingDone
          ? "Edit service record"
          : "Log completed service",
    fields: [
      {
        name: "items",
        label: "What was done",
        type: "list",
        value: attaching
          ? [...serviceItems(existing), ...newItems]
          : combining
          ? [...serviceItems(existing), ...combining.flatMap((record) => serviceItems(record))]
          : existing
            ? serviceItems(existing)
            : folding
              ? folding.flatMap((record) => serviceItems(record))
              : preset
                ? [{ title: preset.title, costCents: null, notes: null }]
                : [],
        suggestions: serviceSuggestions(state),
        // The running total below the list is what actually gets saved as
        // this record's cost, so it has to count labor along with the items
        // -- otherwise it stops matching the receipt the moment there's any.
        extraCostField: "laborCost",
        hint: attaching
          ? newItems.length
            ? "The new job is at the bottom. Add its cost if it had one."
            : "This visit already lists that job, so there's no new line."
          : combining
          ? "Everything from the records you picked, as one trip. Their costs and parts came with them — check the total before saving."
          : folding
            ? "Everything on the service list, as one trip. Put a cost against each job, and take off any line you didn't have done — those stay on the list."
            : "One trip, several jobs — add a line for each. The total is added up for you.",
        onChange: kitAutofill(state, "partsUsed"),
      },
      {
        name: "servicedOn",
        label: "Date",
        type: "date",
        half: true,
        value: existing?.servicedOn || todayISO(),
      },
      {
        name: "odometer",
        label: "Odometer (mi)",
        type: "number",
        inputmode: "numeric",
        min: 0,
        half: true,
        value:
          existing?.odometerMiles != null
            ? String(existing.odometerMiles)
            : // An old visit with no mileage wasn't at today's.
              odometerMiles !== null && !attaching && !isEditingDone
              ? String(odometerMiles)
              : "",
      },
      {
        name: "shop",
        label: "Shop (optional)",
        type: "text",
        half: true,
        value: combining ? sharedShop([existing, ...combining]) : attaching ? existing.shop || "" : existing?.shop || (folding ? sharedShop(folding) : "") || preset?.shop || "",
        placeholder: "Dave's Auto",
        suggestions: shops,
      },
      {
        name: "laborCost",
        label: "Labor cost (optional)",
        type: "number",
        step: "0.01",
        inputmode: "decimal",
        min: 0,
        half: true,
        // Combining or folding several visits into one brings their labor
        // costs with them, added together -- same as items and parts do,
        // nothing about the trip gets left behind.
        value: laborCentsSoFar ? (laborCentsSoFar / 100).toFixed(2) : "",
        placeholder: "60.00",
        hint: "Added on top of the items above.",
      },
      {
        name: "partsFrom",
        label: "Parts from",
        type: "select",
        value: attaching
          ? attachedFrom === "shop" ? "shop" : "shelf"
          : existing?.partsFrom === "shop" || (folding || []).some((record) => record.partsFrom === "shop") || preset?.shop ? "shop" : "shelf",
        options: [
          { value: "shelf", label: "My shelf" },
          { value: "shop", label: "The shop supplied them" },
        ],
        hint: "Parts the shop supplied are kept on the record but never touch your inventory.",
      },
      {
        name: "partsUsed",
        label: "Parts used (optional)",
        type: "parts",
        // Marking a scheduled job done starts from what's already reserved
        // for it -- taken off the shelf back when the job was booked, not a
        // second trip to the shelf now; a whole visit starts from what all of
        // its jobs had reserved, added up the same way. Change the picked
        // parts here and only the difference moves, in either direction.
        value: attaching
          ? [...asList(existing.parts), ...newParts]
          : combining
          ? [...(existing?.parts || []), ...combining.flatMap((record) => record.parts || [])]
          : existing?.parts ||
            (completing && existing ? existing.partsNeeded : null) ||
            (folding ? partsNeededAcross(folding) : null) ||
            preset?.partsNeeded ||
            [],
        // The jobs being logged here have their own parts set aside; those
        // count as available to this visit, not against it.
        catalogue: partsCatalogue(state, existing, ...(folding || []), ...(combining || [])),
        vehicleId: state.id,
        // What the shelf says these cost can be dropped onto one of the jobs
        // above, so the receipt doesn't have to be added up by hand.
        appliesTo: "items",
        hint: "Only the difference from what's already reserved moves when this is saved.",
      },
      {
        name: "photos",
        label: "Receipt photos (optional)",
        type: "photos",
        value: mergedPhotos,
        hint: photoError
          ? "Receipts couldn't be loaded — publish firestore.rules from the repo in your Firebase console. Everything else here still saves."
          : "Photographed receipts are shrunk to fit before they're saved — enough to read, not enough to fill up your database.",
      },
      // Repeating is about one job, and this visit has others: a job being
      // added brings its own interval with it (below).
      ...(attaching
        ? []
        : [{
        name: "repeatMiles",
        label: "Do it again in (mi)",
        type: "number",
        inputmode: "numeric",
        min: 0,
        half: true,
        value: existing?.repeatMiles != null ? String(existing.repeatMiles) : "",
        placeholder: "5000",
      },
      {
        name: "repeatMonths",
        label: "…or in (months)",
        type: "number",
        inputmode: "numeric",
        min: 0,
        half: true,
        value: existing?.repeatMonths != null ? String(existing.repeatMonths) : "",
        placeholder: "6",
      },]),
    ],
    submitLabel: attaching ? "Add to visit" : combining ? "Combine records" : folding ? "Log the visit" : completing ? "Mark done" : "Save",
    destructive: isEditingDone && !attaching ? { label: "Delete this service record" } : null,
    validate: (v) => {
      const named = (v.items || []).filter((item) => item.title);
      if (!named.length) return "What was done? Add at least one item.";
      if (!v.servicedOn) return "Pick the date it was done.";
      if ((v.items || []).some((item) => item.costCents !== null && Number.isNaN(item.costCents))) {
        return "One of those costs doesn't look like an amount.";
      }
      if (v.laborCost && Number.isNaN(dollarsToCents(v.laborCost))) return "That labor cost doesn't look like an amount.";
      // Only what's being entered now is questioned, not what was already saved.
      const odo = v.odometer ? Math.round(Number(v.odometer)) : null;
      const untouched = existing && v.servicedOn === existing.servicedOn && odo === (existing.odometerMiles ?? null);
      return ask(odo === null || untouched ? null : mileageQuestion(v.servicedOn, odo, state.fillups));
    },
  });
  if (!values) return;
  if (values.__destructive) {
    await deleteService(state, existing.id);
    return;
  }

  if (isMember(userId())) return sendForApproval(state, "done", existing, values, review);

  const odo = values.odometer ? Math.round(Number(values.odometer)) : null;
  const repeatMiles = values.repeatMiles ? Math.round(Number(values.repeatMiles)) : null;
  const repeatMonths = values.repeatMonths ? Math.round(Number(values.repeatMonths)) : null;
  const laborCostCents = values.laborCost ? dollarsToCents(values.laborCost) : null;

  const items = (values.items || []).filter((item) => item.title);
  const partsUsed = values.partsUsed || [];
  const payload = {
    title: visitTitle(items),
    status: "done",
    servicedOn: values.servicedOn,
    odometerMiles: odo,
    items,
    // Kept alongside the items so lists and totals don't have to add them up
    // every time they render -- labor on top, since it's the visit's own
    // cost rather than any one job's.
    costCents: (itemsTotalCents(items) || 0) + (laborCostCents || 0) || null,
    laborCostCents,
    shop: values.shop || null,
    // Notes belong to the item they're about now; the field stays on the record
    // so anything written before this still reads back.
    notes: null,
    repeatMiles: attaching ? existing.repeatMiles ?? null : repeatMiles,
    repeatMonths: attaching ? existing.repeatMonths ?? null : repeatMonths,
    dueOn: null,
    dueOdometerMiles: null,
    parts: partsUsed,
    partsFrom: values.partsFrom === "shop" ? "shop" : "shelf",
    committed: false,
    partsNeeded: null,
  };

  // What was already reserved against this record is given back before the
  // new list is taken off, so saving moves the shelf by the difference
  // rather than charging it twice -- a done record's actual usage, or a
  // still-open one's reservation, whichever this one has. Combining folds in
  // what the merged-away records had already reserved too -- those parts
  // left the shelf once, when each visit was first logged, and moving them
  // onto this record isn't a second trip to the shelf. A brand new record
  // (folding or a fresh log) has nothing of its own yet; a folded record's
  // own reservation is released separately below, as each one comes off the
  // list.
  //
  // Done before the record itself is written, not after: the record's own
  // status and parts are what say this reservation already happened, so
  // writing those first and the shelf second would leave it saying so
  // without it being true if the two calls were ever split by a lost
  // connection or a closed tab in between.
  // Settled first, so a job finished while the shelf is still making its move
  // to physical counting can't have its parts handed back by that move too.
  await ensurePhysicalStock();
  const partsBefore = combining
    ? [...takenFor(existing), ...combining.flatMap((record) => takenFor(record))]
    : takenFor(existing);
  // The shelf moves here without logging each step: what the log should say
  // about a finished visit is what it used, which is written once below,
  // after any folded-in jobs have handed back what they had set aside.
  // Parts the shop supplied are on the record but never on the shelf.
  const usedFromShelf = payload.partsFrom === "shop" ? [] : partsUsed;
  // Not waited for yet: writes are sent in the order they're made, and the
  // page behind can show the job done without the server confirming each part.
  const shelfMoved = applyPartUsage(partsBefore, usedFromShelf, { quiet: true });

  const services = collection(db, "vehicles", state.id, "services");
  let serviceId;
  if (existing) {
    serviceId = existing.id;
    await updateDoc(doc(db, "vehicles", state.id, "services", existing.id), payload);
  } else {
    // Photos picked while filling the sheet in are written once the record they
    // belong to exists, so a receipt can be attached as the service is logged
    // rather than after saving and reopening it.
    serviceId = (await addDoc(services, { ...payload, createdAt: serverTimestamp() })).id;
  }
  await shelfMoved;

  const photoSaveError = await saveServicePhotos(state.id, serviceId, values.photos, {
    hadCount: existingPhotos.length,
  });
  if (photoSaveError) {
    await openAlertModal(
      "The service record saved, but the receipt photos didn't. Publish firestore.rules from the repo in your Firebase console and try adding them again."
    );
  }

  // The visit is now what says these jobs were done, so their scheduled records
  // come off the list. Matching is by name, the way the rest of the app decides
  // two jobs are the same one -- so a line renamed on the sheet leaves its
  // record behind rather than guessing, which is the harmless way to be wrong.
  const foldedAway = folding ? folding.filter((record) => saidDone(record, items)) : [];
  const handedBack = [];
  for (const record of foldedAway) {
    // Each one had already reserved its own parts when it was booked --
    // releasing that here, per record, is what the combined deduction above
    // is actually being weighed against.
    // Nothing, normally: a booked job's parts were only set aside. See
    // takenFor for the one case where booking took them.
    handedBack.push(...takenFor(record));
    await applyPartUsage(takenFor(record), [], { quiet: true });
    await deleteServicePhotos(state.id, record.id);
    await deleteDoc(doc(db, "vehicles", state.id, "services", record.id));
  }
  await logVisitParts([...partsBefore, ...handedBack], usedFromShelf, {
    vehicleId: state.id,
    title: payload.title,
    on: values.servicedOn,
    // A job going from booked to done says it used its parts even though the
    // shelf doesn't move -- they came off when it was booked.
    finishing: existing?.status === "scheduled" || foldedAway.length > 0,
    // What the visit had already used is in the log from when it was saved.
    earlier: attaching ? partsBefore : [],
  }).catch((err) => console.warn("Couldn't log the visit's parts", err));

  // A combined-away record is absorbed whole, not judged item by item -- its
  // parts and photos already moved onto this record above, so removing it here
  // must not touch the shelf again, only clear what it leaves behind: its own
  // photo subcollection and the document itself.
  if (combining) {
    for (const record of combining) {
      await deleteServicePhotos(state.id, record.id);
      await deleteDoc(doc(db, "vehicles", state.id, "services", record.id));
    }
  }

  // A repeat interval schedules the next one straight away, which is the whole
  // point of recording "every 5,000 miles" -- otherwise it lives in your head.
  const scheduleNext = (title, everyMiles, everyMonths, shop) =>
    addDoc(services, {
      title,
      status: "scheduled",
      dueOn: everyMonths ? addMonthsISO(values.servicedOn, everyMonths) : null,
      dueOdometerMiles: everyMiles && odo !== null ? odo + everyMiles : null,
      shop: shop || null,
      notes: null,
      servicedOn: null,
      odometerMiles: null,
      costCents: null,
      repeatMiles: everyMiles || null,
      repeatMonths: everyMonths || null,
      createdAt: serverTimestamp(),
    });
  if (attaching) {
    for (const record of foldedAway.filter((candidate) => candidate.repeatMiles || candidate.repeatMonths)) {
      await scheduleNext(record.title, record.repeatMiles, record.repeatMonths, record.shop);
    }
    showToast(`Added to your ${formatISO(values.servicedOn, { withYear: "auto" })} visit`);
  } else if (
    (repeatMiles || repeatMonths) &&
    // Correcting a finished record isn't doing the job again: its next one was
    // scheduled when it was first saved, unless the interval is what changed.
    !(isEditingDone && repeatMiles === (existing.repeatMiles ?? null) && repeatMonths === (existing.repeatMonths ?? null))
  ) {
    await scheduleNext(payload.title, repeatMiles, repeatMonths, values.shop);
    showToast("Logged — next one scheduled");
  } else if (combining) {
    showToast(`Combined ${combining.length + 1} records into one visit`);
  } else if (folding) {
    showToast(`Logged ${items.length} job${items.length === 1 ? "" : "s"} as one visit`);
  } else {
    showToast("Service logged");
  }

  if (review) await clearSubmission(review.id);
  await recomputeSummary(state.id);
}

// A shop only carries into the visit if every job on the list agrees on it;
// two different shops is a question for you, not a guess for the sheet.
function sharedShop(records) {
  const named = [...new Set(records.map((record) => record.shop).filter(Boolean))];
  return named.length === 1 ? named[0] : "";
}

// What the whole visit needs off the shelf: every job's own reservation,
// added up, so two oil changes on one trip ask for both lots of oil rather
// than one.
//
// Each part stays on the job it was booked for: the same part needed by two
// jobs is two rows, one per job, so the visit can say which job it went on
// rather than lumping it all onto whichever job is listed first.
function partsNeededAcross(records) {
  const merged = new Map();
  for (const record of records) {
    const job = record.title || serviceItems(record).find((item) => item.title)?.title || null;
    for (const need of record.partsNeeded || []) {
      if (!need.partId) continue;
      const forJob = need.forJob || job;
      const key = `${need.partId}|${normalizeJob(forJob)}`;
      const current = merged.get(key) || { ...need, forJob, quantity: 0 };
      current.quantity += Number(need.quantity) || 0;
      merged.set(key, current);
    }
  }
  return [...merged.values()];
}

// Whether a scheduled record's job is among the ones the saved visit covered.
function saidDone(record, items) {
  const covered = new Set(items.map((item) => normalizeJob(item.title)));
  return serviceItems(record).some((item) => item.title && covered.has(normalizeJob(item.title)));
}

async function deleteService(state, id) {
  const removed = state.services.find((service) => service.id === id);
  if (!removed) return;
  // Says what goes and what stays, which depends on how far along it is.
  const done = removed.status === "done";
  // A plan hasn't taken any parts, and a tool never leaves the shelf.
  const hasParts =
    (done || isCommitted(removed)) &&
    takenFor(removed).some((used) => {
      const part = (state.parts || []).find((candidate) => candidate.id === used.partId);
      return part && partKind(part) !== "tool";
    });
  const ok = await openConfirmModal({
    title: done ? "Delete this record?" : isCommitted(removed) ? "Delete this booking?" : "Delete this plan?",
    message: [
      done ? "This removes it from the history." : null,
      hasParts ? "Its parts go back on the shelf." : null,
      done ? null : "Past records and any repeating reminder stay.",
    ]
      .filter(Boolean)
      .join(" "),
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;
  // Whatever it took off the shelf goes back on -- a done record's actual
  // usage, or a still-open one's reservation, whichever this one has.
  await ensurePhysicalStock();
  await applyPartUsage(takenFor(removed), [], { vehicleId: state.id, title: removed.title });
  await deleteServicePhotos(state.id, id);
  await deleteDoc(doc(db, "vehicles", state.id, "services", id));
  await recomputeSummary(state.id);
}

function openVehicleMenu(state) {
  openPickerModal({
    title: state.vehicle.name,
    options: [
      ...(isMember(userId()) ? [] : [{ value: "edit", label: "Edit details" }, { value: "import", label: "Import from a spreadsheet" }]),
      { value: "qr", label: "Show QR code" },
      ...(isMember(userId()) ? [] : [{ value: "delete", label: "Delete vehicle" }]),
    ],
  }).then((choice) => {
    if (choice === "edit") openEditVehicleForm(state);
    else if (choice === "import") chooseImport(state);
    else if (choice === "qr") openQrModal(location.href, `Scan to open ${state.vehicle.name}`);
    else if (choice === "delete") deleteVehicle(state);
  });
}

async function openEditVehicleForm(state) {
  const { vehicle } = state;
  const values = await openFormModal({
    title: "Edit vehicle",
    fields: [
      { name: "name", label: "Name", type: "text", value: vehicle.name || "" },
      { name: "year", label: "Year", type: "number", inputmode: "numeric", half: true, value: vehicle.year || "" },
      { name: "make", label: "Make", type: "text", half: true, value: vehicle.make || "" },
      { name: "model", label: "Model", type: "text", half: true, value: vehicle.model || "" },
      {
        name: "startOdometer",
        label: "Starting odometer",
        type: "number",
        inputmode: "numeric",
        min: 0,
        half: true,
        value: vehicle.startOdometerMiles != null ? String(vehicle.startOdometerMiles) : "",
        hint: "Only used until your first fill-up or service gives a newer reading.",
      },
    ],
    submitLabel: "Save changes",
    validate: (v) => (v.name ? null : "The vehicle needs a name."),
  });
  if (!values) return;

  await updateDoc(doc(db, "vehicles", state.id), {
    name: values.name,
    year: values.year || null,
    make: values.make || null,
    model: values.model || null,
    startOdometerMiles: values.startOdometer ? Math.round(Number(values.startOdometer)) : null,
  });
  await recomputeSummary(state.id);
  showToast("Vehicle updated");
}

async function deleteVehicle(state) {
  const ok = await openConfirmModal({
    title: "Delete vehicle?",
    message: `This deletes ${state.vehicle.name} along with its gas log and service records. It can't be undone.`,
    confirmLabel: "Delete",
    danger: true,
  });
  if (!ok) return;

  // Deleting a document doesn't touch what's underneath it, so the fill-ups,
  // service records and any receipts under those have to go explicitly or
  // they'd linger as orphans.
  const batch = writeBatch(db);
  const serviceSnap = await getDocs(collection(db, "vehicles", state.id, "services"));
  for (const service of serviceSnap.docs) {
    try {
      const photoSnap = await getDocs(collection(db, "vehicles", state.id, "services", service.id, "photos"));
      photoSnap.forEach((photo) => batch.delete(photo.ref));
    } catch (err) {
      console.warn("Couldn't list receipt photos while deleting", err);
    }
  }
  for (const sub of ["fillups", "services", "schedule"]) {
    const snap = await getDocs(collection(db, "vehicles", state.id, sub));
    snap.forEach((docSnap) => batch.delete(docSnap.ref));
  }
  batch.delete(doc(db, "vehicles", state.id));
  await batch.commit();
  goTo("./");
}

// ---------------------------------------------------------------------------
// Service schedule
//
// The rest of the app records what happened. This page records what's supposed
// to happen: how often each job comes round on this vehicle. Intervals sit on
// the vehicle because they differ between them -- a van that tows wants its oil
// changed sooner than a car that does the school run.
//
// Nothing here is a reminder in its own right; the next-due figures are worked
// out from the history every time the page opens, so logging a service moves
// them on its own. "Add to service list" is there for when you want one to show
// up alongside the jobs you've booked in.
// ---------------------------------------------------------------------------

function renderScheduleView(id) {
  $app.innerHTML = `
    ${
      new URLSearchParams(location.search).get("from") === "service"
        ? `<a class="back-link" href="?service">&larr; Service</a>`
        : `<a class="back-link" href="?vehicle=${encodeURIComponent(id)}">&larr; Back</a>`
    }
    <div id="schedule-body"><p class="loading">Loading…</p></div>
  `;

  const bodyEl = document.getElementById("schedule-body");
  const state = { id, vehicle: null, services: null, fillups: [], schedule: null, parts: [], serviceNames: [] };

  bodyEl.addEventListener("click", (event) => {
    const target = event.target.closest("[data-act]");
    if (!target) return;
    Promise.resolve(handleScheduleAction(target.dataset.act, target.dataset.id, state)).catch(reportActionFailure);
  });

  const render = () => {
    if (!state.vehicle || !state.services || !state.schedule) return;
    bodyEl.innerHTML = scheduleBodyHtml(state);
  };

  onSnapshot(doc(db, "vehicles", id), (snap) => {
    if (!snap.exists()) {
      bodyEl.innerHTML = `<div class="card"><p class="empty">This vehicle doesn't exist any more.</p></div>`;
      return;
    }
    state.vehicle = { id: snap.id, ...snap.data() };
    render();
  });
  onSnapshot(collection(db, "vehicles", id, "services"), (snap) => {
    state.services = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  });
  onSnapshot(collection(db, "vehicles", id, "fillups"), (snap) => {
    state.fillups = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  });
  onSnapshot(collection(db, "vehicles", id, "schedule"), (snap) => {
    state.schedule = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    render();
  });
  onSnapshot(
    collection(db, "parts"),
    (snap) => {
      state.parts = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
      state.parts.sort((a, b) => String(a.name || "").localeCompare(String(b.name || "")));
    },
    // The picker is just a little shorter if this fails; nothing here depends on it.
    (err) => console.warn("Couldn't read the parts list", err)
  );
  onSnapshot(
    collection(db, "serviceNames"),
    (snap) => {
      state.serviceNames = snap.docs.map((d) => ({ id: d.id, ...d.data() }));
    },
    // The suggestions are just a little shorter if this fails.
    (err) => console.warn("Couldn't read the service names list", err)
  );
}

function scheduleBodyHtml(state) {
  const odometerMiles = currentOdometer(state.vehicle, state.fillups, state.services);
  const rows = scheduleRows(state.schedule, state.services, {
    odometerMiles,
    today: new Date(),
    vehicleYear: state.vehicle.year,
  });
  const openByTitle = new Map();
  for (const service of state.services.filter((candidate) => candidate.status !== "done")) {
    const title = normalizeJob(service.title);
    // Booked once and planned again: the one with a date is the news.
    if (!openByTitle.has(title) || isCommitted(service)) openByTitle.set(title, service);
  }

  return `
    <div class="page-head">
      <h1><span class="emoji">🗓️</span>Service schedule</h1>
      <button class="secondary small" data-act="add-plan">+ Add a service</button>
    </div>
    <p class="hint">${escapeHtml(state.vehicle.name)} · ${formatMiles(odometerMiles)} on the odometer.
    How often each job comes round, and when it's next needed. Worked out from what you've
    logged, so it moves on its own as you log more. To do one, plan it from <a href="?service">Service</a>.</p>

    ${
      rows.length
        ? `<div class="list schedule-list">${rows
            .map((row) => scheduleRowHtml(row, odometerMiles, openByTitle, state.parts))
            .join("")}</div>`
        : `<p class="empty small">Nothing set up yet. Add the jobs this vehicle needs on a
           schedule — an oil change every 5,000 miles, an inspection every year — and this page
           will tell you when each one is next due.</p>`
    }
  `;
}

function intervalText(entry) {
  const parts = [];
  if (entry.everyMiles) parts.push(`every ${entry.everyMiles.toLocaleString()} mi`);
  if (entry.everyMonths) parts.push(`every ${entry.everyMonths} month${entry.everyMonths === 1 ? "" : "s"}`);
  return parts.join(" or ") || "no interval set";
}

function scheduleRowHtml(row, odometerMiles, openByTitle, parts) {
  const lastDone = row.lastDone
    ? `last done ${[
        row.lastDone.servicedOn ? formatISO(row.lastDone.servicedOn) : null,
        row.lastDone.odometerMiles !== null ? `at ${formatMiles(row.lastDone.odometerMiles)}` : null,
      ]
        .filter(Boolean)
        .join(" ")}`
    : row.countedFrom
      ? `never logged — counting from new, ${formatISO(row.countedFrom.servicedOn)} at ${formatMiles(row.countedFrom.odometerMiles)}`
      : "never logged — the first one you log starts the clock";

  // Only an entry with nothing to count from at all -- nothing logged and no
  // model year -- has no next-due to show.
  const next =
    row.status.key === "unknown"
      ? ""
      : `<span class="row-meta">next: ${escapeHtml(dueSummary(row, odometerMiles))}</span>`;

  // Already acted on: what's been decided says more than when it's due, which
  // the line under it still gives.
  const open = openByTitle.get(normalizeJob(row.title));
  const badge = !open ? row.status : serviceStage(open) === "scheduled" ? { key: "booked", label: "Scheduled" } : { key: "booked", label: "Planned" };

  return `
    <div class="row service-row ${row.status.key} tappable" data-act="edit-plan" data-id="${row.id}">
      <div class="row-main">
        <span class="row-title-text">${escapeHtml(row.title)}</span>
        <span class="row-meta">${escapeHtml(intervalText(row))}</span>
        <span class="row-meta">${escapeHtml(lastDone)}</span>
        ${next}
        ${partsNeededHtml(row, parts)}
      </div>
      <div class="row-side">
        <span class="badge ${badge.key}">${escapeHtml(badge.label)}</span>
      </div>
    </div>
  `;
}

// The jobs a vehicle already has planned or scheduled, so none is planned twice.
function onListTitles(services) {
  return new Set(
    (services || []).filter((service) => service.status !== "done").map((service) => normalizeJob(service.title))
  );
}

function handleScheduleAction(action, id, state) {
  if (!state.vehicle) return null;
  switch (action) {
    case "add-plan":
      return openPlanForm(state, null);
    case "edit-plan":
      return openPlanForm(state, state.schedule.find((entry) => entry.id === id) || null);
    default:
      return null;
  }
}

async function openPlanForm(state, existing) {
  const suggestions = serviceNameSuggestions(state.serviceNames || [], state.id, { favoritesOnly: true });

  const values = await openFormModal({
    title: existing ? "Edit schedule entry" : "Add to the schedule",
    hint: "Set a mileage interval, a time interval, or both — whichever comes round first is what counts.",
    fields: [
      {
        name: "title",
        label: "Service",
        type: "text",
        value: existing?.title || "",
        placeholder: "Oil change",
        suggestions,
        hint: suggestions.length
          ? undefined
          : "Nothing's favorited yet — star a name on the Service names page to offer it here.",
        onChange: kitAutofill(state, "partsNeeded"),
      },
      {
        name: "everyMiles",
        label: "Every (mi)",
        type: "number",
        inputmode: "numeric",
        min: 0,
        half: true,
        value: existing?.everyMiles != null ? String(existing.everyMiles) : "",
        placeholder: "5000",
      },
      {
        name: "everyMonths",
        label: "…or every (months)",
        type: "number",
        inputmode: "numeric",
        min: 0,
        half: true,
        value: existing?.everyMonths != null ? String(existing.everyMonths) : "",
        placeholder: "6",
      },
      {
        name: "partsNeeded",
        label: "Parts needed (optional)",
        type: "parts",
        value: existing?.partsNeeded || [],
        catalogue: partsCatalogue(state),
        vehicleId: state.id,
        hint: "What this job uses every time it comes round. Planning the job brings these with it.",
      },
    ],
    submitLabel: existing ? "Save changes" : "Add it",
    destructive: existing ? { label: "Remove from the schedule" } : null,
    validate: (v) => {
      if (!v.title) return "What service is it?";
      if (!v.everyMiles && !v.everyMonths) return "Add a mileage interval, a time interval, or both.";
      return null;
    },
  });
  if (!values) return;

  if (values.__destructive) {
    await deleteDoc(doc(db, "vehicles", state.id, "schedule", existing.id));
    showToast("Removed from the schedule");
    return;
  }

  const payload = {
    title: values.title,
    everyMiles: values.everyMiles ? Math.round(Number(values.everyMiles)) : null,
    everyMonths: values.everyMonths ? Math.round(Number(values.everyMonths)) : null,
    partsNeeded: values.partsNeeded || [],
  };

  if (existing) {
    await updateDoc(doc(db, "vehicles", state.id, "schedule", existing.id), payload);
  } else {
    await addDoc(collection(db, "vehicles", state.id, "schedule"), { ...payload, createdAt: serverTimestamp() });
  }
  showToast(existing ? "Schedule updated" : "Added to the schedule");
}

// Turns a due entry into a real scheduled job, so it appears in the vehicle's
// service list and on the garage badge alongside anything booked in by hand.
//
// `partsNeeded` comes from the caller rather than being read off `entry`
// directly -- the schedule page passes the entry's own list, but a caller is
// free to book the same entry without one.
// Hands back what it wrote, so a caller holding its own copy of the garage
// could move the row across without reading it all again.
async function bookScheduleEntry(vehicleId, entry, services, { partsNeeded = [], shop = null } = {}) {
  if (onListTitles(services).has(normalizeJob(entry.title))) {
    await openAlertModal(`${entry.title} is already planned.`);
    return null;
  }

  const payload = {
    title: entry.title,
    status: "scheduled",
    dueOn: entry.dueOn ?? null,
    dueOdometerMiles: entry.dueOdometerMiles ?? null,
    shop,
    partsFrom: shop ? "shop" : "shelf",
    notes: null,
    servicedOn: null,
    odometerMiles: null,
    costCents: null,
    repeatMiles: entry.everyMiles ?? null,
    repeatMonths: entry.everyMonths ?? null,
    partsNeeded,
  };

  const added = await addDoc(collection(db, "vehicles", vehicleId, "services"), {
    ...payload,
    createdAt: serverTimestamp(),
  });
  // The schedule entry's parts list is only a default until this moment --
  // booking the job is what sets those parts aside.
  await recomputeSummary(vehicleId);
  showToast(`${entry.title} planned`);
  return { id: added.id, ...payload };
}

// Moves the shelf by the difference between what a record used to book and what
// it books now. Every change is an atomic increment on its own part document,
// so nothing here depends on reading a quantity first -- two people logging
// service at the same time each get their subtraction.
//
// `job` says which vehicle and service this was, for the stock log: each part
// the shelf moved for gets an entry naming the job, so a part's history shows
// where it went without anyone having to log it twice.
async function applyPartUsage(before, after, job = {}) {
  // `quiet` moves the shelf without logging, for a caller that logs the
  // whole change itself (see logVisitParts).
  const deltas = new Map();
  const names = new Map();
  // The job each part went on, where the rows say: the newer rows first, so
  // a part moved to another job is logged under the one it's on now.
  const jobs = new Map();
  for (const used of [...before, ...after]) if (used.partId && used.name) names.set(used.partId, used.name);
  for (const used of [...after, ...before]) {
    if (!used.partId || !used.forJob) continue;
    const list = jobs.get(used.partId) || [];
    if (!list.includes(used.forJob)) list.push(used.forJob);
    jobs.set(used.partId, list);
  }
  for (const used of before) deltas.set(used.partId, (deltas.get(used.partId) || 0) + Number(used.quantity || 0));
  for (const used of after) deltas.set(used.partId, (deltas.get(used.partId) || 0) - Number(used.quantity || 0));

  // Every part's change is handed over before any is waited for, so what a
  // caller writes next is queued behind all of them, whatever the signal.
  const moves = [...deltas]
    .filter(([partId, delta]) => partId && delta)
    .map(([partId, delta]) => ({
      partId,
      delta,
      moved: updateDoc(doc(db, "parts", partId), { quantity: increment(delta), updatedAt: serverTimestamp() }).then(
        () => true,
        (err) => {
          // A part deleted from the list since is the usual reason; the record
          // still says what it used.
          console.warn("Couldn't adjust the shelf for a part", partId, err);
          return false;
        }
      ),
    }));
  for (const { partId, delta, moved } of moves) {
    if (!(await moved) || job.quiet) continue;
    // The log is a nicety on top of the shelf move, never a reason for the
    // job's own save to fail.
    await logStock(
      { id: partId, name: names.get(partId) },
      {
        kind: "job",
        change: delta,
        on: job.on,
        vehicleId: job.vehicleId || null,
        serviceTitle: (jobs.get(partId) || []).join(", ") || job.title || null,
        unit: [...before, ...after].find((used) => used.partId === partId)?.unit || "each",
      }
    ).catch((err) => console.warn("Couldn't log a job's parts", partId, err));
  }
}

// One log entry per part for a finished visit: what it used, on which job,
// and how far that moved the shelf -- often not at all, since a booked job's
// parts came off when it was booked. Logged when the shelf moved, or when the
// visit is the moment a booked job became done; re-saving a finished visit
// unchanged logs nothing.
// `earlier` is what the visit had already used and logged, when more is being
// added to it: only the rest is logged now.
async function logVisitParts(before, after, { vehicleId, title, on, finishing, earlier = [] }) {
  const byPart = new Map();
  const tally = (list, key) => {
    for (const used of list || []) {
      if (!used || !used.partId) continue;
      const entry = byPart.get(used.partId) || { before: 0, after: 0, name: used.name, unit: used.unit, jobs: [] };
      entry[key] += Number(used.quantity) || 0;
      if (key === "after" && used.forJob && !entry.jobs.includes(used.forJob)) entry.jobs.push(used.forJob);
      byPart.set(used.partId, entry);
    }
  };
  tally(before, "before");
  tally(after, "after");

  for (const [partId, part] of byPart) {
    const change = roundQty(part.before - part.after);
    const had = earlier.filter((used) => used.partId === partId);
    const used = roundQty(part.after - had.reduce((sum, row) => sum + (Number(row.quantity) || 0), 0));
    if (!change && !(finishing && used > 0)) continue;
    const jobs = part.jobs.filter((job) => !had.some((row) => row.forJob === job));
    await logStock(
      { id: partId, name: part.name },
      {
        kind: "job",
        done: true,
        change,
        quantity: used > 0 ? used : Math.abs(change),
        unit: part.unit || "each",
        on,
        vehicleId,
        serviceTitle: (jobs.length ? jobs : part.jobs).join(", ") || title || null,
      }
    );
  }
}

// ---------------------------------------------------------------------------
// Receipt photos
//
// One document per photo in a subcollection under the service record, so the
// service list stays light: it reads the records themselves, and the pictures
// are only fetched when a record is opened. The count is kept on the record so
// the list can show a paperclip without reading any of them.
// ---------------------------------------------------------------------------

// Receipts are an extra on the record, not a precondition for opening it. If
// they can't be read -- most likely because firestore.rules hasn't been
// published since photos were added, so the subcollection is denied by default
// -- the sheet still opens with everything else editable and says why the
// pictures are missing.
async function loadServicePhotos(vehicleId, serviceId) {
  try {
    const snap = await getDocs(collection(db, "vehicles", vehicleId, "services", serviceId, "photos"));
    return {
      photos: snap.docs
        .map((docSnap) => ({ id: docSnap.id, ...docSnap.data() }))
        .sort((a, b) => String(a.addedOn || "").localeCompare(String(b.addedOn || ""))),
      error: null,
    };
  } catch (err) {
    console.warn("Couldn't load receipt photos", err);
    return { photos: [], error: err };
  }
}

// Deleting a document leaves whatever is underneath it, so the photos have to
// go explicitly or they'd linger unreachable.
async function deleteServicePhotos(vehicleId, serviceId) {
  try {
    const snap = await getDocs(collection(db, "vehicles", vehicleId, "services", serviceId, "photos"));
    await Promise.all(snap.docs.map((docSnap) => deleteDoc(docSnap.ref)));
  } catch (err) {
    // Better to leave a picture behind than to refuse to delete the record.
    console.warn("Couldn't clear receipt photos", err);
  }
}

async function saveServicePhotos(vehicleId, serviceId, photos, { hadCount = 0 } = {}) {
  if (!photos) return null;
  const { items = [], removedIds = [] } = photos;
  const added = items.filter((photo) => !photo.id);

  // Nothing to do is the common case when someone edits a record's costs, so
  // don't write -- and don't risk failing -- for no reason.
  if (!added.length && !removedIds.length && items.length === hadCount) return null;

  const photosRef = collection(db, "vehicles", vehicleId, "services", serviceId, "photos");
  try {
    for (const id of removedIds) {
      await deleteDoc(doc(db, "vehicles", vehicleId, "services", serviceId, "photos", id));
    }
    for (const photo of added) {
      await addDoc(photosRef, {
        dataUrl: photo.dataUrl,
        width: photo.width,
        height: photo.height,
        bytes: photo.bytes,
        addedOn: new Date().toISOString(),
        createdAt: serverTimestamp(),
      });
    }
    // Kept on the record itself so the list can show the paperclip cheaply.
    await updateDoc(doc(db, "vehicles", vehicleId, "services", serviceId), { photoCount: items.length });
    return null;
  } catch (err) {
    // The record itself is already saved by this point; say what didn't make it
    // rather than pretending the whole edit failed.
    console.warn("Couldn't save receipt photos", err);
    return err;
  }
}

// ---------------------------------------------------------------------------
// Importing a gas log from a spreadsheet
//
// import.js works out what the file contains and gets it confirmed; this part
// is only the writing, which it hands back here so that module never has to
// know Firestore exists.
// ---------------------------------------------------------------------------

function chooseImport(state) {
  openPickerModal({
    title: "Import from a spreadsheet",
    options: [
      { value: "fillups", label: "⛽ Fill-ups" },
      { value: "services", label: "🔧 Service records" },
    ],
  }).then((choice) => {
    if (choice) startImport(state, choice);
  });
}

// The spreadsheet readers are a good chunk of code that most sessions never
// touch, so they're fetched at the moment someone actually imports rather than
// on every load of the app at a gas pump.
async function startImport(state, kind) {
  const { openImportModal, PROFILES } = await import("./import.js");
  const importingFuel = kind === "fillups";

  openImportModal({
    profile: PROFILES[kind],
    vehicleName: state.vehicle.name,
    existing: importingFuel ? state.fillups : state.services,
    onImport: async (entries, onProgress) => {
      const written = importingFuel
        ? await writeImported(state.id, "fillups", entries, fillupDoc, onProgress)
        : await writeImported(state.id, "services", entries, serviceDoc, onProgress);
      await recomputeSummary(state.id);
      const noun = importingFuel ? "fill-up" : "service record";
      showToast(`Imported ${written} ${noun}${written === 1 ? "" : "s"}`);
    },
  });
}

const fillupDoc = (entry) => ({
  odometerMiles: entry.odometerMiles,
  gallons: entry.gallons,
  totalCents: entry.totalCents,
  fullTank: entry.fullTank,
  filledOn: entry.filledOn,
  station: entry.station,
});

// Imported service records keep the same shape as ones added by hand, so
// nothing downstream has to know where they came from. A repeat interval isn't
// set here on purpose: a history of twelve oil changes would otherwise schedule
// twelve identical reminders.
const serviceDoc = (entry) => ({
  title: entry.title,
  status: entry.recordStatus,
  // Rows from one trip to the shop arrive already folded into a single visit,
  // each job a line on it.
  items: entry.items || [{ title: entry.title, costCents: entry.costCents, notes: entry.notes }],
  servicedOn: entry.servicedOn,
  odometerMiles: entry.odometerMiles,
  costCents: entry.costCents,
  shop: entry.shop,
  notes: entry.notes,
  dueOn: entry.dueOn,
  dueOdometerMiles: entry.dueOdometerMiles,
  repeatMiles: null,
  repeatMonths: null,
});

// Firestore takes at most 500 writes in a batch, so a long history goes up in
// chunks -- with the count reported back so the button can say where it's got to.
const IMPORT_CHUNK = 400;

async function writeImported(vehicleId, subcollection, entries, toDoc, onProgress) {
  const target = collection(db, "vehicles", vehicleId, subcollection);
  let written = 0;

  for (let start = 0; start < entries.length; start += IMPORT_CHUNK) {
    const chunk = entries.slice(start, start + IMPORT_CHUNK);
    const batch = writeBatch(db);
    for (const entry of chunk) {
      batch.set(doc(target), { ...toDoc(entry), source: "import", createdAt: serverTimestamp() });
    }
    await batch.commit();
    written += chunk.length;
    onProgress(written);
  }

  return written;
}

// ---------------------------------------------------------------------------
// Denormalized summary
//
// The garage list wants each vehicle's odometer, average MPG, and next service
// without reading every fill-up for every vehicle, so those three are cached on
// the vehicle document and refreshed after each write.
// ---------------------------------------------------------------------------

async function recomputeSummary(id) {
  const [fillupsSnap, servicesSnap, vehicleSnap] = await Promise.all([
    getDocs(collection(db, "vehicles", id, "fillups")),
    getDocs(collection(db, "vehicles", id, "services")),
    getDoc(doc(db, "vehicles", id)),
  ]);

  const fillups = fillupsSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  const services = servicesSnap.docs.map((d) => ({ id: d.id, ...d.data() }));
  if (!vehicleSnap.exists()) return;

  const { summary } = computeFuelStats(fillups);
  const odometerMiles = currentOdometer(vehicleSnap.data(), fillups, services);
  const ctx = { odometerMiles, today: new Date() };
  const open = openServices(services, ctx);
  const next = open[0] || null;

  await updateDoc(doc(db, "vehicles", id), {
    odometerMiles,
    // What the garage's look-ahead needs from the whole history, worked out
    // here -- where that history is being read anyway -- rather than by
    // reading every fill-up and finished service on each garage visit.
    milesPerDay: milesPerDay(fillups),
    lastDoneByJob: lastDoneByJob(services),
    avgMpg: summary.avgMpg,
    lastMpg: summary.lastMpg,
    ...historySummary(services, fillups),
    statsVersion: STATS_VERSION,
    nextService: next
      ? {
          title: next.title,
          dueOn: next.dueOn ?? null,
          dueOdometerMiles: next.dueOdometerMiles ?? null,
        }
      : null,
  });
}

window.__garageStarted = true;
onSignInChange(() => {
  showPage();
  keepPushAddressCurrent().catch((err) => console.warn("Couldn't refresh the push address", err));
});
