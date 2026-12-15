/**
 * Drives the built web app in a real Chrome and saves screenshots of every page. Needs a running API (see scripts/smoke.mjs) and Chrome.
 *   node scripts/ui-check.mjs http://localhost:3199 /tmp/shots
 * Fails when a page throws a console error or an uncaught exception.
 */
import { chromium } from "playwright-core";
const base = process.argv[2] ?? "http://localhost:3199";
const out = process.argv[3] ?? "/tmp/hub-shots";
const browser = await chromium.launch({ executablePath: process.env.CHROME ?? "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", headless: true });
const page = await (await browser.newContext({ viewport: { width: 1360, height: 900 } })).newPage();
const problems = [];
page.on("pageerror", (e) => problems.push(`exception: ${e.message}`));
page.on("console", (m) => { if (m.type() === "error") problems.push(`console: ${m.text()}`); });
const shot = async (name) => { await page.waitForTimeout(700); await page.screenshot({ path: `${out}/${name}.png`, fullPage: false }); console.log(`shot ${name}`); };

await page.goto(base);
await page.waitForSelector("text=Sign in", { timeout: 15000 }).catch(() => {});
await shot("01-login");
await page.fill('input[type="email"]', "owner@example.com");
await page.fill('input[type="password"]', "Smoke-test-pass-1");
await page.click('button:has-text("Sign in")');
await page.waitForSelector("text=Dashboard", { timeout: 15000 });
for (const [path, name, wait] of [["/", "02-dashboard", "text=Hello"], ["/numbers", "03-numbers", "text=Numbers and groups"], ["/calendar", "04-calendar", "text=Posting calendar"], ["/library", "05-templates", "text=Templates"], ["/analytics", "06-analytics", "text=Analytics"],
  ["/admin/users", "07-people", "text=People"], ["/admin/integrations", "08-integrations", "text=API and webhooks"], ["/admin/settings", "09-settings", "text=Settings"], ["/admin/activity", "10-activity", "text=Activity log"], ["/admin/system", "11-system", "text=System"]]) {
  await page.goto(base + path);
  await page.waitForSelector(wait, { timeout: 15000 }).catch(() => problems.push(`page ${path} did not show ${wait}`));
  await shot(name);
}
await browser.close();
if (problems.length) { console.error("PROBLEMS:\n" + [...new Set(problems)].join("\n")); process.exit(1); }
console.log("UI CHECK PASSED");
