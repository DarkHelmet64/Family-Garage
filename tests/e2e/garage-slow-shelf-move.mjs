// The one-time move to physical shelf counts runs a transaction per part,
// and those need the server. On a connection that's slow to answer, the
// garage screen mustn't sit on "Loading…" waiting for them: Coming Up and
// the open jobs are drawn first, and the move happens behind them.
import path from "node:path";
import { fileURLToPath } from "node:url";
import { launchApp, check, report } from "../helpers/serve.mjs";

const FIXTURE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "fixtures", "standard.mjs");
// None of the standard garage's parts has made the move yet, so there's a
// transaction to wait on -- and with __txHang, it never answers.
const app = await launchApp(FIXTURE);
const { page, base } = app;
await page.addInitScript(() => {
  window.__txHang = true;
});

await page.goto(base);
await page.waitForSelector(".vehicle-row");
const drawn = await page
  .waitForFunction(
    () => {
      const body = document.getElementById("coming-up-body");
      return body && !body.querySelector(".loading");
    },
    null,
    { timeout: 4000 }
  )
  .then(() => true, () => false);
check("Coming Up draws while the shelf move is still waiting on the server", drawn);
const parts = await page.evaluate(() => window.__db.parts.filter((p) => Number(p.stockModel) >= 2).length);
check("…and the move really was still waiting", parts === 0);

report(app.errors);
await app.close();
