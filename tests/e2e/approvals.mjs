// A login that isn't the owner's: sees everything, changes nothing, and what
// it sends in only counts once the owner approves it.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { fileURLToPath } from "node:url";

const { page, base, errors, close } = await launchApp(fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url)));
page.setDefaultTimeout(5000);
const OTHER = "bpPlZmjZ0pd7xhYHsYYXw9VygUk1";
const as = async (uid, address = "") => {
  await page.evaluate((uid) => (uid ? localStorage.setItem("test-uid", uid) : localStorage.removeItem("test-uid")), uid);
  await page.goto(base + address);
  await page.waitForLoadState("networkidle");
  await page.waitForTimeout(150);
};
const saved = (path) => page.evaluate((path) => JSON.parse(sessionStorage.getItem("family-garage-test-standard"))[path] || [], path);
const records = async () => JSON.stringify(await page.evaluate(() => { const { submissions, ...rest } = JSON.parse(sessionStorage.getItem("family-garage-test-standard")); return Object.entries(rest).filter(([path, rows]) => rows.length && !path.startsWith("submissions")); }));
const toast = (text) => page.waitForFunction((text) => document.body.innerText.includes(text), text, { timeout: 5000 }).then(() => true, () => false);
const field = (name) => `[data-field="${name}"]`;
const shot = async (name) => process.env.SHOTS && page.screenshot({ path: `${process.env.SHOTS}/${name}.png`, fullPage: true });

process.on("uncaughtException", async (err) => {
  report();
  console.log(String(err).slice(0, 400));
  await shot("stuck");
  process.exit(1);
});

await page.goto(base);
await as(OTHER);
const before = await records();

// Looking.
for (const [address, text] of [["", "Blue Odyssey"], ["?service", "Brake pads"], ["?parts", "Oil filter"], ["?history", "Oil change"], ["?vehicle=v1", "Blue Odyssey"], ["?vehicle=v1&schedule", "Tire rotation"], ["?purchases", "Show older purchases"], ["?names", "Oil change"]]) {
  await as(OTHER, address);
  check(`${address || "the garage"} opens`, (await page.innerText("#app")).includes(text));
  const offered = await page.evaluate(() => [...document.querySelectorAll("#app button")].filter((b) => b.offsetParent).map((b) => b.textContent.trim()).filter((text) => /delete|remove|bought|add|merge|combine|not now|use|schedule…|plan it|^plan$|edit/i.test(text)));
  check(`${address || "the garage"} offers no other change`, offered.length === 0);
  if (offered.length) console.log(offered);
  await shot(`member${address.replace(/\W/g, "-")}`);
}
await as(OTHER, "?parts");
await page.click('[data-act="edit-part"][data-id="p2"]');
await page.waitForSelector(".form-grid");
check("a part opens to read only", (await page.locator("#form-submit").isHidden()) && (await page.locator("#form-destructive").count()) === 0 && (await page.locator(field("name")).isDisabled()));
check("its history can still be seen", /history/.test(await page.innerText(".modal, .modal-overlay")) && !/Recount what/.test(await page.innerText(".modal, .modal-overlay")));
await page.keyboard.press("Enter");
await page.click("#form-cancel");
await as(OTHER, "?purchases");
await page.click('[data-act="show-older-purchases"]');
await page.click('[data-act="delete-purchase"]');
check("tapping a purchase does nothing", !(await page.locator(".modal-overlay").count()));

await as(OTHER);
const jobs = await page.locator("#coming-up-body .att-row").count();
check("every job needing attention still says what it is", jobs > 2 && (await page.locator("#coming-up-body .att-row:visible").count()) === jobs);

// Sending in a fill-up.
await as(OTHER);
await page.click('[data-act="garage-fillup"][data-id="v1"]');
await page.waitForSelector(field("odometer"));
await page.fill(field("odometer"), "98700");
await page.fill(field("gallons"), "11");
await page.fill(field("total"), "33");
check("it's sent, not saved", (await page.innerText("#form-submit")) === "Send for approval");
await page.click("#form-submit");
check("and says so", await toast("Sent for approval"));
await page.waitForSelector("#approvals .att-row");
check("the sender sees it waiting", /Sent for approval[^]*New fill-up[^]*Waiting/i.test(await page.innerText("#approvals")));
await shot("member-waiting");

// A change to a fill-up already there.
await as(OTHER, "?vehicle=v1");
await page.click('[data-act="edit-fillup"][data-id="f3"]');
await page.waitForSelector(field("total"));
check("a fill-up can't be deleted", !(await page.locator("#form-destructive").count()));
await page.fill(field("total"), "52.50");
await page.click("#form-submit");
await toast("Sent for approval");

// A service already done, using a part.
await as(OTHER, "?vehicle=v1");
await page.click('[data-act="complete-service"][data-id="b2"], [data-act="edit-service"][data-id="b2"]').catch(() => {});
if (!(await page.locator(field("servicedOn")).count())) {
  await page.keyboard.press("Escape");
  await as(OTHER, "?service");
  await page.locator('[data-act="done-open"][data-id="v1|b2"]').first().click();
}
await page.waitForSelector(field("servicedOn"));
await page.fill(field("odometer"), "98800");
await page.click("#form-submit");
await toast("Sent for approval");
check("none of it touched a record", (await records()) === before);
check("three are waiting", (await saved("submissions")).length === 3);

// Fixing one before it's looked at.
await as(OTHER);
await page.locator("#approvals .att-row", { hasText: "New fill-up" }).click();
await page.click('[data-choice="fix"]');
await page.waitForSelector(field("total"));
check("it opens as it was sent", (await page.inputValue(field("odometer"))) === "98700" && (await page.inputValue(field("total"))) === "33");
await page.fill(field("total"), "34");
await page.click("#form-submit");
await toast("Sent for approval");
const fixed = (await saved("submissions")).find((row) => !row.recordId);
check("sending it again changes the one sent", (await saved("submissions")).length === 3 && fixed.values.total === "34" && fixed.timesSent === 2);

// The owner.
await as(null);
check("a finished job says so", /Done: Wiper blades/.test(await page.innerText("#approvals")));
check("the owner sees all three, and from whom", (await page.locator("#approvals .att-row").count()) === 3 && /from family/.test(await page.innerText("#approvals")));
await shot("owner-garage");
await page.locator("#approvals .att-row", { hasText: "Change to a fill-up" }).click();
await page.waitForSelector(".facts");
check("a change shows only what's different", /^Total\s+\$50\.00\s+\$52\.50$/.test((await page.innerText(".facts")).trim()));
await shot("owner-change");
await page.click('[data-choice="approve"]');
check("approving it", await toast("Fill-up updated"));
check("changes that fill-up", (await saved("vehicles/v1/fillups")).find((f) => f.id === "f3").totalCents === 5250);

await page.locator("#approvals .att-row", { hasText: "New fill-up" }).click();
await page.click('[data-choice="approve"]');
await toast("Fill-up logged");
const added = (await saved("vehicles/v1/fillups")).filter((f) => f.odometerMiles === 98700);
check("a new one is logged once, and counts", added.length === 1 && added[0].totalCents === 3400 && (await saved("vehicles")).find((v) => v.id === "v1").odometerMiles === 98700);

const shelf = async (id) => (await saved("parts")).find((p) => p.id === id).quantity;
const filters = await shelf("p2");
await page.locator("#approvals .att-row", { hasText: "Wiper" }).click();
await page.waitForSelector(".facts");
await shot("owner-service");
await page.click('[data-choice="approve"]');
check("approving the service", await toast("logged"));
await page.waitForFunction(() => document.getElementById("approvals").hidden, null, { timeout: 5000 }).catch(() => {});
const done = (await saved("vehicles/v1/services")).find((s) => s.id === "b2");
check("marks that job done, with its parts off the shelf", done.status === "done" && done.odometerMiles === 98800 && (done.parts || []).length === 2 && (await shelf("p2")) <= filters);
check("nothing is left waiting", (await saved("submissions")).length === 0 && (await page.locator("#approvals").isHidden()));

// Declining, with a reason, and an odd mileage getting a second look.
await as(OTHER);
await page.click('[data-act="garage-fillup"][data-id="v2"]');
await page.waitForSelector(field("odometer"));
await page.fill(field("odometer"), "45600");
await page.fill(field("gallons"), "12");
await page.fill(field("total"), "36");
await page.click("#form-submit");
await toast("Sent for approval");
await as(null);
await page.click("#approvals .att-row");
await page.click('[data-choice="decline"]');
await page.fill(field("note"), "Wrong truck");
await page.click("#form-submit");
await toast("Declined");
check("declined, it leaves the owner's list", await page.locator("#approvals").isHidden());
await as(OTHER);
check("and tells the sender why", /Wrong truck[^]*Declined/i.test(await page.innerText("#approvals")));
await page.click("#approvals .att-row");
await page.click('[data-choice="withdraw"]');
await toast("Removed");
check("who can clear it", (await saved("submissions")).length === 0);
check("the declined one was never logged", !(await saved("vehicles/v2/fillups")).some((f) => f.odometerMiles === 45600));

check("no page errors", errors.length === 0);
if (errors.length) console.log(errors);
await close();
report();
