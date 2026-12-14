import { expect, test } from "@playwright/test";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const ROOT = join(import.meta.dirname, "../../..");
const TILL = "01900000-0000-7000-8000-0000000000a1";
const API = "http://localhost:3100/api/v1";
const AGENT = "http://127.0.0.1:4101";

function ean13(body12: string): string {
  const s = [...body12].reduce((a, d, i) => a + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return body12 + String((10 - (s % 10)) % 10);
}
// Demo barcodes: prefix 299 + product index (see apps/api/src/seed.ts). RICE-5KG is the first product (0x101), SODA-500ML the 7th.
const RICE = ean13("299" + String(0x101).padStart(9, "0"));
const SODA = ean13("299" + String(0x107).padStart(9, "0"));

const admin = { "x-api-key": "dev-admin-key" };
const adminGet = async (p: string) => (await fetch(`${API}${p}`, { headers: admin })).json();

let agent: ChildProcess | null = null;
async function startAgent(dataDir: string, apiBase = API, till = { id: TILL, token: "dev-till-token-1" }, requireLogin = false) {
  agent = spawn("pnpm", ["--filter", "@mercanta/pos", "exec", "tsx", "src/server.ts"], {
    cwd: ROOT,
    env: { ...process.env, DATA_DIR: dataDir, PORT: "4101", API_BASE: apiBase, REQUIRE_LOGIN: requireLogin ? "1" : "0", TILL_ID: till.id, TILL_TOKEN: till.token, SYNC_INTERVAL_MS: "500", UI_DIR: join(ROOT, "apps/pos/dist-ui") },
    stdio: "ignore",
    detached: true,
  });
  for (let i = 0; i < 100; i++) {
    try { if ((await fetch(`${AGENT}/api/state`)).ok) return; } catch { /* not up yet */ }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error("till agent did not start");
}
async function stopAgent() {
  if (agent?.pid) { try { process.kill(-agent.pid, "SIGKILL"); } catch { /* already gone */ } }
  agent = null;
  await new Promise((r) => setTimeout(r, 500));
}
test.afterEach(stopAgent);

test("offline cash sale survives network loss and terminal restart, syncs once, shows in back office", async ({ page }) => {
  const dataDir = mkdtempSync(join(tmpdir(), "till-e2e-"));
  await startAgent(dataDir);
  await page.goto(`${AGENT}/`);

  // Cold till syncs the catalogue, then selling is allowed.
  await expect(page.getByTestId("net")).toHaveText("Online", { timeout: 15_000 });
  await expect(page.getByTestId("blocked")).toHaveCount(0);

  // Cut the network, then sell: scan rice once and soda twice.
  await fetch(`${AGENT}/sim/network`, { method: "POST", body: JSON.stringify({ online: false }) });
  await page.getByTestId("scan").fill(RICE);
  await page.getByTestId("add").click();
  await page.getByTestId("scan").fill(SODA);
  await page.getByTestId("add").click();
  await page.getByTestId("scan").fill(SODA);
  await page.getByTestId("add").click();
  await expect(page.getByTestId("total")).toContainText("7,700");
  await page.getByTestId("tendered").fill("10000");
  await page.getByTestId("pay-cash").click();
  await expect(page.getByTestId("done")).toBeVisible();
  await expect(page.getByTestId("change")).toHaveText("2,300");
  await expect(page.getByTestId("done")).toContainText("Not a fiscal receipt yet");

  // Receipt was printed through the simulator and the sale is queued locally.
  const printer = await (await fetch(`${AGENT}/sim/printer`)).json();
  expect(printer.jobs).toHaveLength(1);
  expect(printer.jobs[0].lines.join("\n")).toContain("Rice 5kg");
  expect(printer.jobs[0].lines.join("\n")).toContain("NOT A FISCAL RECEIPT");
  expect(printer.drawerKicks).toBe(1);
  await expect(page.getByTestId("pending")).toContainText("1");
  expect(await adminGet("/admin/sales")).toHaveLength(0); // central system has not seen it

  // Terminal restarts while still unable to reach the server: the sale must still be there.
  await stopAgent();
  await startAgent(dataDir, "http://localhost:9/api/v1");
  await page.reload();
  await expect(page.getByTestId("pending")).toContainText("1");
  await expect(page.getByTestId("recent")).toContainText("-000001");

  // Connectivity returns (agent restarted against the real API): sync delivers exactly once.
  await stopAgent();
  await startAgent(dataDir);
  await page.reload();
  await expect(page.getByTestId("pending")).toContainText("0", { timeout: 15_000 });
  await page.getByTestId("sync-now").click(); // extra sync attempts must not duplicate
  await page.getByTestId("sync-now").click();

  const sales = await adminGet("/admin/sales");
  expect(sales).toHaveLength(1);
  const detail = await adminGet(`/admin/sales/${sales[0].id}`);
  expect(detail.total).toBe("7700.0000");
  expect(detail.movements).toHaveLength(2);

  // Back office shows the sale and the stock ledger movement.
  await page.goto(`http://localhost:3101/`);
  await expect(page.getByTestId("sales")).toContainText("-000001");
  await page.getByRole("link", { name: /-000001/ }).click();
  await expect(page.getByTestId("lines")).toContainText("Rice 5kg");
  await expect(page.getByTestId("movements")).toContainText("-1");
  await expect(page.getByTestId("movements")).toContainText("-2");
  await expect(page.getByTestId("fiscal")).toContainText("acknowledged");
  await page.goto(`http://localhost:3101/stock`);
  const rice = page.getByTestId("balances").getByRole("row", { name: /RICE-5KG/ });
  await expect(rice).toContainText("119"); // 120 opening - 1

  // Refund one rice through the till UI (online now): stock comes back, ledger stays balanced, back office shows the cancellation.
  await page.goto(`${AGENT}/`);
  await expect(page.getByTestId("net")).toHaveText("Online", { timeout: 15_000 });
  await page.getByTestId("refund-1").click();
  await page.getByTestId("refund-qty-1").fill("1");
  await page.getByTestId("do-refund").click();
  await expect(page.getByTestId("refund-done")).toContainText("6,500");
  const lastPrint = (await (await fetch(`${AGENT}/sim/printer`)).json()).jobs.at(-1).lines.join("\n");
  expect(lastPrint).toContain("REFUND of receipt");
  await expect.poll(async () => (await adminGet(`/admin/sales/${sales[0].id}`)).refunds.length, { timeout: 15_000 }).toBe(1);
  const after = await adminGet(`/admin/sales/${sales[0].id}`);
  expect(after.journal.map((j: { postingType: string }) => j.postingType)).toEqual(["sale", "refund"]);
  await page.goto(`http://localhost:3101/sales/${sales[0].id}`);
  await expect(page.getByTestId("refunds")).toContainText("6,500");
  await page.goto(`http://localhost:3101/ledger`);
  await expect(page.getByTestId("balanced")).toContainText("balanced");
  await page.goto(`http://localhost:3101/stock`);
  await expect(page.getByTestId("balances").getByRole("row", { name: /RICE-5KG/ })).toContainText("120");

  // Fiscal: the earlier sale was fiscalized by the (mock) provider once it synced; a provider outage leaves new sales visibly unfiscalized, then catches up.
  await page.goto(`${AGENT}/`);
  await expect(page.getByTestId("fiscal-1")).toContainText("Fiscal #");
  await page.goto(`http://localhost:3101/sales/${sales[0].id}`);
  await expect(page.getByTestId("fiscal-doc")).toContainText("NS #");
  const sim = (body: object) => fetch(`${API}/admin/fiscal/sim`, { method: "POST", headers: { ...admin, "content-type": "application/json" }, body: JSON.stringify(body) });
  await sim({ localDown: true });
  await page.goto(`${AGENT}/`);
  await expect(page.getByTestId("net")).toHaveText("Online", { timeout: 15_000 });
  await page.getByTestId("scan").fill(SODA);
  await page.getByTestId("add").click();
  await page.getByTestId("tendered").fill("1000");
  await page.getByTestId("pay-cash").click();
  await expect(page.getByTestId("done")).toContainText("Not a fiscal receipt yet");
  await expect.poll(async () => (await adminGet("/admin/fiscal")).pending, { timeout: 15_000 }).toBe(1);
  await page.goto(`http://localhost:3101/fiscal`);
  await expect(page.getByTestId("fiscal-pending-count")).toHaveText("1");
  await sim({ localDown: false });
  await fetch(`${API}/admin/fiscal/retry`, { method: "POST", headers: admin });
  await page.goto(`${AGENT}/`);
  await page.getByTestId("sync-now").click();
  await expect(page.getByTestId("fiscal-3")).toContainText("Fiscal #", { timeout: 15_000 });

  // Inventory: receive goods through the API, see the receipt and a matching valuation in the back office, then change a price in the UI.
  const riceId = (await adminGet("/admin/products")).find((p: { sku: string }) => p.sku === "RICE-5KG").id;
  const grn = await fetch(`${API}/admin/goods-receipts`, { method: "POST", headers: { ...admin, "content-type": "application/json" }, body: JSON.stringify({ reference: "E2E-GRN-1", lines: [{ productId: riceId, quantity: "10", unitCost: "4600" }] }) });
  expect(grn.status).toBe(201);
  await page.goto(`http://localhost:3101/inventory`);
  await expect(page.getByTestId("receipts")).toContainText("E2E-GRN-1");
  await expect(page.getByTestId("valuation")).toContainText("matches");
  await page.goto(`http://localhost:3101/products`);
  await page.getByLabel("new price for RICE-5KG").fill("6600");
  await page.getByRole("row", { name: /RICE-5KG/ }).getByRole("button", { name: "Save" }).click();
  await expect(page.getByTestId("price-RICE-5KG")).toHaveText("6,600");
  await page.goto(`http://localhost:3101/audit`);
  await expect(page.getByTestId("audit")).toContainText("product.update");
});

test("the last unit is sold once; the second attempt is refused with a clear message and nothing is committed", async ({ page }) => {
  const dataDir = mkdtempSync(join(tmpdir(), "till-e2e-"));
  await startAgent(dataDir, API, { id: "01900000-0000-7000-8000-0000000000a2", token: "dev-till-token-2" }, true); // till 2: its own idempotency keys; cashier login required
  await page.goto(`${AGENT}/`);
  await expect(page.getByTestId("net")).toHaveText("Online", { timeout: 15_000 });
  // Cashier login (ADR 004): wrong PIN refused, right PIN accepted, then a till session with a float is opened.
  await expect(page.getByTestId("login-gate")).toBeVisible();
  await expect(page.getByTestId("scan")).toHaveCount(0); // no selling before login
  await page.getByTestId("login-user").selectOption({ label: "Alice (cashier)" });
  await page.getByTestId("login-pin").fill("9999");
  await page.getByTestId("login-submit").click();
  await expect(page.getByTestId("login-error")).toContainText("Wrong PIN");
  await page.getByTestId("login-pin").fill("1111");
  await page.getByTestId("login-submit").click();
  await page.getByTestId("float").fill("5000");
  await page.getByTestId("open-session").click();
  await expect(page.getByTestId("who")).toContainText("Alice");
  const LAST = ean13("299" + String(0x101 + 17).padStart(9, "0")); // 18th demo product: LAST-ONE
  // Payments (Slice 6): a full mobile-money sale (simulated gateway), then a request that hangs and is cancelled; no sale is created for the second.
  const psim = (body: object) => fetch(`${API}/admin/payments/sim`, { method: "POST", headers: { ...admin, "content-type": "application/json" }, body: JSON.stringify(body) });
  await psim({ method: "momo_mtn", behaviour: "approve", down: false });
  await page.getByTestId("scan").fill(SODA);
  await page.getByTestId("add").click();
  await page.getByTestId("tender-momo_mtn").click();
  await page.getByTestId("tender-phone").fill("250788123456");
  await page.getByTestId("tender-send").click();
  await expect(page.getByTestId("intent-captured")).toBeVisible({ timeout: 15_000 });
  await page.getByTestId("pay-cash").click();
  await expect(page.getByTestId("done")).toBeVisible();
  expect(((await (await fetch(`${AGENT}/sim/printer`)).json()).jobs.at(-1).lines as string[]).join("\n")).toContain("MTN MoMo");
  await page.getByRole("button", { name: "New sale" }).click();
  await psim({ method: "momo_mtn", behaviour: "hang" });
  await page.getByTestId("scan").fill(SODA);
  await page.getByTestId("add").click();
  await page.getByTestId("tender-momo_mtn").click();
  await page.getByTestId("tender-phone").fill("250788123456");
  await page.getByTestId("tender-send").click();
  await expect(page.getByTestId("intent-pending")).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId("pay-cash")).toBeDisabled(); // cannot finish while the answer is unknown
  await page.getByTestId("intent-cancel").click();
  await expect(page.getByTestId("intent-cancelled")).toBeVisible();
  await psim({ method: "momo_mtn", behaviour: "approve" });
  await page.getByTestId("scan").fill(SODA); // leave the cart; the cancelled intent is dismissed by the next sale
  await expect.poll(async () => (await adminGet("/admin/sales")).length, { timeout: 15_000 }).toBe(3); // rice + soda + fiscal-outage soda from test 1, plus the MoMo sale
  await page.goto("http://localhost:3101/payments");
  await expect(page.getByTestId("payments-all")).toContainText("captured");
  await expect(page.getByTestId("payments-all")).toContainText("cancelled");
  await page.goto(`${AGENT}/`);

  for (const attempt of [1, 2]) {
    await page.getByTestId("scan").fill(LAST);
    await page.getByTestId("add").click();
    await page.getByTestId("tendered").fill("1000");
    await page.getByTestId("pay-cash").click();
    if (attempt === 1) {
      await expect(page.getByTestId("done")).toBeVisible();
      await page.getByRole("button", { name: "New sale" }).click();
    } else {
      await expect(page.getByTestId("msg")).toContainText("Not enough stock");
      await expect(page.getByTestId("msg")).toContainText("available 0");
    }
  }
  // Close the shift: expected 5000 float + 1000 sale = 6000; the cashier counted 5900, so the variance is -100 and reaches the ledger.
  await page.getByTestId("close-session").click();
  await page.getByTestId("counted").fill("5900");
  await page.getByTestId("do-close").click();
  await expect(page.getByTestId("close-result")).toContainText("-100");
  await expect.poll(async () => (await adminGet("/admin/sessions"))[0]?.variance, { timeout: 15_000 }).toBe("-100.0000");
  const tb = await adminGet("/admin/trial-balance");
  expect(tb.balanced).toBe(true);
  expect(tb.rows.find((r: { code: string }) => r.code === "5200").balance).toBe("100.0000");
  await expect.poll(async () => (await adminGet("/admin/sales")).length, { timeout: 15_000 }).toBe(4); // rice + soda from the first test, plus this one (counted above, with the MoMo sale)
});
