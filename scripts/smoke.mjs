/**
 * End-to-end smoke test of a running Community Hub (API plus worker) over HTTP.
 *   node scripts/smoke.mjs http://localhost:3100
 * Creates the owner on a fresh database, adds a number, asks for a QR code and waits for the worker to produce one from WhatsApp.
 * It needs no phone: the QR appearing proves the whole chain (API, database, worker, WhatsApp connection).
 */
const base = (process.argv[2] ?? "http://localhost:3100").replace(/\/+$/, "");
let cookie = "";
const step = (m) => console.log(`- ${m}`);
async function call(method, path, body) {
  const res = await fetch(base + path, { method, headers: { "x-requested-with": "hub", ...(body ? { "content-type": "application/json" } : {}), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const set = res.headers.get("set-cookie");
  if (set) cookie = set.split(";")[0];
  const text = await res.text();
  let json = null; try { json = JSON.parse(text); } catch { json = text; }
  return { status: res.status, json };
}
const must = (cond, msg) => { if (!cond) { console.error(`FAILED: ${msg}`); process.exit(1); } };

const health = await call("GET", "/api/health");
must(health.status === 200 && health.json.db, "health"); step(`health ok (worker running: ${health.json.worker})`);
const page = await fetch(base + "/"); must(page.ok && (await page.text()).includes("<div id=\"root\">"), "web app served"); step("web app served");
const cfg = await call("GET", "/api/public-config");
if (cfg.json.needsSetup) { must((await call("POST", "/api/setup", { email: "owner@example.com", name: "Owner", password: "Smoke-test-pass-1" })).status === 200, "setup"); step("owner created"); }
else { must((await call("POST", "/api/auth/login", { email: "owner@example.com", password: "Smoke-test-pass-1" })).status === 200, "login"); step("signed in"); }
const settings = await call("GET", "/api/settings"); must(settings.json.settings.length > 40, "settings listed"); step(`${settings.json.settings.length} settings available in the admin panel`);
const acc = await call("POST", "/api/accounts", { label: "Smoke number" }); must(acc.status === 201, "number created"); const id = acc.json.account.id; step("number added");
must((await call("POST", `/api/accounts/${id}/link`, { method: "qr" })).status === 200, "link requested"); step("link requested, waiting for the worker and WhatsApp...");
let qr = "";
for (let i = 0; i < 40 && !qr; i++) { await new Promise((r) => setTimeout(r, 1500)); qr = (await call("GET", `/api/accounts/${id}/status`)).json.account.qr; }
must(qr && qr.length > 100, "a QR code arrived from WhatsApp"); step(`QR code received (${qr.length} characters)`);
const sys = await call("GET", "/api/system/status"); must(sys.json.worker.running, "worker heartbeat"); step("worker heartbeat ok");
await call("POST", `/api/accounts/${id}/unlink`); await call("DELETE", `/api/accounts/${id}`); step("cleaned up");
console.log("SMOKE TEST PASSED");
