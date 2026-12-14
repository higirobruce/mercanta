import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { EscPosPrinterSimulator } from "@mercanta/hardware";
import { AuthError, PaymentNotCapturedError, PaymentOfflineError, NotFoundError, SaleBlockedError, StockRefusedError, TillAgent } from "./agent.js";
import { LocalStore } from "./store.js";

const MIME: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".json": "application/json" };

export function startTillServer(opts: { port: number; agent: TillAgent; printer: EscPosPrinterSimulator; uiDir?: string }) {
  const { agent, printer } = opts;
  const send = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json", "access-control-allow-origin": "*" });
    res.end(JSON.stringify(body));
  };
  const readBody = (req: IncomingMessage) => new Promise<any>((resolve, reject) => {
    let d = "";
    req.on("data", (c) => (d += c));
    req.on("end", () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
  });

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    try {
      if (req.method === "OPTIONS") { res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type", "access-control-allow-methods": "GET,POST" }); return res.end(); }
      if (url.pathname === "/api/state") return send(res, 200, agent.state());
      if (url.pathname === "/api/lookup") return send(res, 200, agent.lookup(url.searchParams.get("code") ?? ""));
      if (url.pathname === "/api/search") return send(res, 200, agent.o.store.search(url.searchParams.get("q") ?? ""));
      if (url.pathname === "/api/sales" && req.method === "GET") return send(res, 200, agent.recentSales());
      if (url.pathname === "/api/sale" && req.method === "POST") return send(res, 201, await agent.sell(await readBody(req)));
      if (url.pathname === "/api/payment" && req.method === "POST") return send(res, 201, await agent.startPayment(await readBody(req)));
      if (url.pathname.startsWith("/api/payment/") && url.pathname.endsWith("/cancel") && req.method === "POST") return send(res, 200, await agent.cancelPayment(url.pathname.split("/")[3]!));
      if (url.pathname.startsWith("/api/payment/")) return send(res, 200, await agent.paymentStatus(url.pathname.split("/")[3]!));
      if (url.pathname.startsWith("/api/refundable/")) return send(res, 200, agent.refundable(Number(url.pathname.split("/").pop())));
      if (url.pathname === "/api/refund" && req.method === "POST") return send(res, 201, await agent.refund(await readBody(req)));
      if (url.pathname.startsWith("/api/reprint/") && req.method === "POST") { await agent.reprint(Number(url.pathname.split("/").pop())); return send(res, 200, { ok: true }); }
      if (url.pathname === "/api/cashiers") return send(res, 200, agent.cashiers());
      if (url.pathname === "/api/login" && req.method === "POST") { const b = await readBody(req); return send(res, 200, agent.login(String(b.cashierId), String(b.pin))); }
      if (url.pathname === "/api/logout" && req.method === "POST") { agent.logout(); return send(res, 200, { ok: true }); }
      if (url.pathname === "/api/session/open" && req.method === "POST") return send(res, 201, agent.openSession(String((await readBody(req)).openingFloat ?? "0")));
      if (url.pathname === "/api/session/expected") return send(res, 200, { expected: agent.expectedCash() });
      if (url.pathname === "/api/session/cash" && req.method === "POST") { const b = await readBody(req); return send(res, 201, agent.cashMove(b.direction, String(b.amount), String(b.reason ?? ""), b.approver)); }
      if (url.pathname === "/api/session/close" && req.method === "POST") return send(res, 200, agent.closeSession(String((await readBody(req)).counted)));
      if (url.pathname === "/api/sync" && req.method === "POST") { await agent.syncNow(); return send(res, 200, agent.state()); }
      // Simulator controls (hardware/network faults) used by demos and E2E tests.
      if (url.pathname === "/sim/network" && req.method === "POST") { agent.networkUp = Boolean((await readBody(req)).online); return send(res, 200, { online: agent.networkUp }); }
      if (url.pathname === "/sim/printer") return send(res, 200, { jobs: printer.jobs, drawerKicks: printer.drawerKicks });
      if (url.pathname === "/sim/printer/fail" && req.method === "POST") { printer.failNext = true; return send(res, 200, { ok: true }); }
      if (opts.uiDir) {
        let rel = normalize(url.pathname).replace(/^(\.\.[/\\])+/, "");
        if (rel === "/" || rel === "") rel = "/index.html";
        const file = join(opts.uiDir, rel);
        if (file.startsWith(opts.uiDir) && existsSync(file) && statSync(file).isFile()) {
          res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream" });
          return res.end(readFileSync(file));
        }
      }
      send(res, 404, { code: "NOT_FOUND" });
    } catch (e) {
      if (e instanceof SaleBlockedError) return send(res, 409, { code: "SALE_BLOCKED", reason: e.reason, message: e.message });
      if (e instanceof StockRefusedError) return send(res, 409, { code: e.code, items: e.items, message: e.message });
      if (e instanceof PaymentOfflineError) return send(res, 409, { code: "PAYMENT_OFFLINE", message: e.message });
      if (e instanceof PaymentNotCapturedError) return send(res, 409, { code: "PAYMENT_NOT_CAPTURED", status: e.status, message: e.message });
      if (e instanceof AuthError) return send(res, e.code === "NOT_ALLOWED" ? 403 : 401, { code: e.code, message: e.message, ...e.extra });
      if (e instanceof NotFoundError) return send(res, 404, { code: "NOT_FOUND", message: e.message });
      send(res, 400, { code: "BAD_REQUEST", message: e instanceof Error ? e.message : String(e) });
    }
  });
  return new Promise<{ close: () => Promise<void>; port: number }>((resolve) =>
    server.listen(opts.port, "127.0.0.1", () => resolve({ port: (server.address() as { port: number }).port, close: () => new Promise((r) => server.close(() => r())) })),
  );
}

// CLI entry: `pnpm --filter @mercanta/pos agent`
if (import.meta.url === `file://${process.argv[1]}`) {
  const dataDir = process.env.DATA_DIR ?? ".data";
  mkdirSync(dataDir, { recursive: true });
  const printer = new EscPosPrinterSimulator();
  const agent = new TillAgent({
    tillId: process.env.TILL_ID ?? "01900000-0000-7000-8000-0000000000a1",
    deviceToken: process.env.TILL_TOKEN ?? "dev-till-token-1",
    apiBase: process.env.API_BASE ?? "http://localhost:3000/api/v1",
    store: new LocalStore(join(dataDir, "till.sqlite")),
    printer,
    requireLogin: process.env.REQUIRE_LOGIN !== "0",
  });
  agent.startBackgroundSync(Number(process.env.SYNC_INTERVAL_MS ?? 3000));
  const uiDir = process.env.UI_DIR ?? join(process.cwd(), "dist-ui");
  void startTillServer({ port: Number(process.env.PORT ?? 4100), agent, printer, uiDir }).then((s) => console.log(`till agent on http://127.0.0.1:${s.port}`));
}
