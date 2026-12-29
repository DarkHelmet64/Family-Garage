// Pop-up sheets: the page behind stays put while one is open, and a sheet fits
// above the on-screen keyboard with its buttons in reach.
import { launchApp, check, report } from "../helpers/serve.mjs";
import { fileURLToPath } from "node:url";

const FIXTURE = fileURLToPath(new URL("../fixtures/standard.mjs", import.meta.url));
const allErrors = [];
for (const [name, viewport] of [["iPad on its side", { width: 1180, height: 740 }], ["iPad upright", { width: 820, height: 1100 }], ["iPhone", { width: 393, height: 700 }]]) {
  const { page, base, errors, close } = await launchApp(FIXTURE, { viewport });
  page.setDefaultTimeout(6000);
  // A keyboard that covers the screen without resizing it, as Safari's does.
  await page.addInitScript(() => {
    const view = Object.assign(new EventTarget(), { scale: 1, offsetTop: 0, offsetLeft: 0, width: innerWidth, height: innerHeight });
    Object.defineProperty(window, "visualViewport", { value: view });
    window.__keyboard = (height, offsetTop = 0) => {
      Object.assign(view, { height: innerHeight - height, offsetTop });
      view.dispatchEvent(new Event("resize"));
    };
  });
  await page.goto(`${base}?service`);
  await page.waitForSelector("#not-due");
  await page.addStyleTag({ content: "#app { min-height: 2400px; }" });
  await page.evaluate(() => window.scrollTo(0, 60));
  const pageTop = () => page.evaluate(() => Math.round(document.getElementById("app").getBoundingClientRect().top));
  const before = await pageTop();

  await page.locator('#due-list [data-act="plan-due"]').last().click();
  await page.waitForSelector("#form-submit");
  await page.waitForTimeout(250);
  const started = await pageTop();
  await page.mouse.move(viewport.width / 2, viewport.height / 2);
  for (let i = 0; i < 5; i++) {
    await page.mouse.wheel(0, 700);
    await page.waitForTimeout(40);
  }
  await page.mouse.move(5, 5);
  await page.mouse.wheel(0, 700);
  await page.waitForTimeout(100);
  check(`${name}: scrolling past the end of a sheet leaves the page where it was`, (await pageTop()) === started);

  const keyboard = Math.round(viewport.height * 0.45);
  for (const [how, offset] of [["", 0], [", nudged up by it", 120]]) {
    await page.focus('[data-field="notes"]');
    await page.evaluate(([keyboard, offset]) => window.__keyboard(keyboard, offset), [keyboard, offset]);
    await page.waitForTimeout(80);
    const at = await page.evaluate(() => {
      const box = (selector) => document.querySelector(selector).getBoundingClientRect();
      return { sheet: box(".modal"), save: box("#form-submit"), field: box('[data-field="notes"]'), view: { top: visualViewport.offsetTop, bottom: visualViewport.offsetTop + visualViewport.height } };
    });
    check(`${name}: the sheet fits above the keyboard${how}`, at.sheet.top >= at.view.top - 1 && at.sheet.bottom <= at.view.bottom + 1);
    check(`${name}: Save shows above it${how}`, at.save.bottom <= at.view.bottom + 1);
    check(`${name}: so does the field being typed in${how}`, at.field.top >= at.view.top && at.field.bottom <= at.save.top + 1);
  }
  const covered = await page.evaluate(() => {
    document.querySelector(".modal").scrollTop = 0;
    const bar = document.querySelector(".modal-actions").getBoundingClientRect();
    const sheet = document.querySelector(".modal").getBoundingClientRect();
    return sheet.bottom - bar.bottom;
  });
  check(`${name}: nothing shows under the buttons`, covered <= 1);
  if (process.env.SHOTS) await page.screenshot({ path: `${process.env.SHOTS}/sheet-${viewport.width}.png` });
  await page.evaluate(() => window.__keyboard(0));
  await page.click("#form-cancel");
  await page.waitForTimeout(100);
  check(`${name}: closing it puts the page back`, (await pageTop()) === before && !(await page.evaluate(() => document.body.classList.contains("sheet-open"))));
  allErrors.push(...errors);
  await close();
}
check("no page errors", allErrors.length === 0);
report(allErrors);
