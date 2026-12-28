// The service worker's push and tap handlers, run as they are in sw.js against
// a stand-in for the browser around them.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const scope = "https://example.test/Family-Garage/";
const handlers = {};
const shown = [];
let windows = [];
const opened = [];
const self = {
  addEventListener: (type, fn) => (handlers[type] = fn),
  location: new URL(scope),
  registration: { scope, showNotification: async (title, options) => shown.push({ title, ...options }) },
  clients: { matchAll: async () => windows, openWindow: async (url) => opened.push(url) },
};
vm.runInNewContext(readFileSync(new URL("../../sw.js", import.meta.url), "utf8"), { self, URL, caches: {}, fetch: null, Response });

const fire = async (type, event) => {
  let work;
  handlers[type]({ ...event, waitUntil: (promise) => (work = promise) });
  await work;
};
const push = (text) => fire("push", { data: { json: () => JSON.parse(text) } });
const tap = (url) => fire("notificationclick", { notification: { close() {}, data: { url } } });

await push(JSON.stringify({ title: "Oil is overdue", body: "Van", url: "./?parts&low" }));
assert.equal(shown[0].title, "Oil is overdue");
assert.equal(shown[0].body, "Van");
assert.equal(shown[0].data.url, "./?parts&low");
await push("not json");
assert.equal(shown[1].title, "Family Garage", "something is always shown");
assert.equal(shown[1].tag, shown[0].tag, "the newest replaces the last");

await tap("./?parts&low");
assert.deepEqual(opened, [`${scope}?parts&low`], "opens the app when it's closed");
const went = [];
windows = [{ url: `${scope}?service`, focus: async () => went.push("focus"), navigate: async (url) => went.push(url) }];
await tap("./");
assert.deepEqual(went, ["focus", scope], "uses the app's own window when it's open");
console.log("service worker push: passed");
