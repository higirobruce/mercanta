import { useCallback, useEffect, useRef, useState } from "react";
import { Decimal } from "decimal.js";
import { t, type Lang } from "./i18n.js";

const AGENT = new URLSearchParams(location.search).get("agent") ?? "";
const api = async (path: string, init?: RequestInit) => {
  const res = await fetch(`${AGENT}${path}`, { ...init, headers: { "content-type": "application/json" } });
  const body = await res.json();
  if (!res.ok) throw Object.assign(new Error(body.message ?? body.code), body);
  return body;
};

interface Item { productId: string; sku: string; name: string; unit: string; taxCode: string; taxRate: string; unitPrice: string }
interface CartLine { item: Item; code: string; qty: string }
interface WinStatus { state: "ok" | "warn" | "critical" | "expired"; remainingMs: number }
interface State { online: boolean; lastError: string | null; pending: number; operationalWindow: WinStatus; fiscalWindow: WinStatus; canSell: { blocked: boolean; reason?: string }; catalogueSize: number }
interface Recent { seq: number; kind: "sale" | "refund"; receiptNo: string; total: string; occurredAt: string; lines: number; fiscal?: "pending" | "acknowledged"; fiscalReceiptNo?: number | null }
interface Refundable { seq: number; receiptNo: string; lines: Array<{ lineNo: number; name: string; unit: string; sold: string; remaining: string; unitPrice: string }> }

const money = (v: string | Decimal) => new Decimal(v).toDecimalPlaces(0, Decimal.ROUND_HALF_UP).toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
const hours = (ms: number) => `${Math.floor(ms / 3_600_000)}h ${String(Math.floor((ms % 3_600_000) / 60_000)).padStart(2, "0")}m`;

export function App() {
  const [lang, setLang] = useState<Lang>("en");
  const [state, setState] = useState<State | null>(null);
  const [cart, setCart] = useState<CartLine[]>([]);
  const [code, setCode] = useState("");
  const [tendered, setTendered] = useState("");
  const [msg, setMsg] = useState<{ kind: "ok" | "err"; text: string } | null>(null);
  const [done, setDone] = useState<{ receiptNo: string; total: string; change: string; printed: boolean } | null>(null);
  const [recent, setRecent] = useState<Recent[]>([]);
  const input = useRef<HTMLInputElement>(null);
  const [refundSale, setRefundSale] = useState<Refundable | null>(null);
  const [refundQty, setRefundQty] = useState<Record<number, string>>({});
  const [refundDone, setRefundDone] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    try { setState(await api("/api/state")); setRecent(await api("/api/sales")); } catch { setState(null); }
  }, []);
  useEffect(() => { void refresh(); const i = setInterval(refresh, 1500); return () => clearInterval(i); }, [refresh]);
  useEffect(() => { input.current?.focus(); }, [cart.length, done]);

  const total = cart.reduce((a, l) => a.plus(new Decimal(l.item.unitPrice).mul(l.qty)), new Decimal(0));
  const blocked = state?.canSell.blocked ?? true;

  async function addCode(raw: string) {
    const c = raw.trim();
    if (!c) return;
    setCode(""); // clear immediately: a fast scanner may type the next code before the lookup returns
    try {
      const item: Item = await api(`/api/lookup?code=${encodeURIComponent(c)}`);
      setCart((cur) => {
        const i = cur.findIndex((l) => l.item.productId === item.productId && item.unit === "pc");
        if (i >= 0) return cur.map((l, k) => (k === i ? { ...l, qty: new Decimal(l.qty).plus(1).toString() } : l));
        return [...cur, { item, code: c, qty: "1" }];
      });
      setMsg(null); setDone(null);
    } catch { setMsg({ kind: "err", text: `${t(lang, "unknown")}: ${c}` }); }
  }

  async function pay(amount: string) {
    try {
      const r = await api("/api/sale", { method: "POST", body: JSON.stringify({ lines: cart.map((l) => ({ barcode: l.code, quantity: l.qty })), tendered: amount }) });
      setDone({ receiptNo: r.receiptNo, total: r.total, change: r.change, printed: r.printed });
      setCart([]); setTendered("");
      void refresh();
    } catch (e: any) {
      if (e.items) setMsg({ kind: "err", text: `${t(lang, e.code)}: ${e.items.map((i: any) => `${i.name} (${t(lang, "available")} ${Number(i.available)}, ${Number(i.requested)})`).join("; ")}` });
      else setMsg({ kind: "err", text: e.reason ? t(lang, e.reason) : e.message });
    }
  }

  async function openRefund(seq: number) {
    setRefundDone(null);
    setRefundQty({});
    setRefundSale(await api(`/api/refundable/${seq}`));
  }
  async function doRefund() {
    if (!refundSale) return;
    const lines = Object.entries(refundQty).filter(([, q]) => q && new Decimal(q).gt(0)).map(([lineNo, quantity]) => ({ lineNo: Number(lineNo), quantity }));
    if (lines.length === 0) return;
    try {
      const r = await api("/api/refund", { method: "POST", body: JSON.stringify({ seq: refundSale.seq, lines }) });
      setRefundDone(`${t(lang, "refundDone")}: ${r.receiptNo} · ${t(lang, "refundTotal")} ${money(r.total)} RWF`);
      setRefundSale(await api(`/api/refundable/${refundSale.seq}`));
      setRefundQty({});
      void refresh();
    } catch (e: any) {
      setMsg({ kind: "err", text: e.reason ? t(lang, e.reason) : e.message });
    }
  }

  const win = (label: string, w?: WinStatus) => w && (
    <span className={`pill ${w.state}`} data-testid={`win-${label}`} title={label}>{t(lang, label === "op" ? "opWindow" : "fiscalWindow")}: {w.state === "expired" ? "0h" : hours(w.remainingMs)} {t(lang, "remaining")}</span>
  );

  return (
    <div className="till">
      <header className="status" data-testid="status-bar">
        <strong>Mercanta</strong>
        <span className={`pill ${state?.online ? "ok" : "critical"}`} data-testid="net">{state?.online ? t(lang, "online") : t(lang, "offline")}</span>
        <span className="pill" data-testid="pending">{t(lang, "pending")}: {state?.pending ?? "-"}</span>
        {win("op", state?.operationalWindow)}
        {win("fi", state?.fiscalWindow)}
        <span className="spacer" />
        <button onClick={() => void api("/api/sync", { method: "POST" }).then(refresh)} data-testid="sync-now">{t(lang, "syncNow")}</button>
        <select value={lang} onChange={(e) => setLang(e.target.value as Lang)} aria-label="language">
          <option value="en">EN</option><option value="rw">RW</option><option value="fr">FR</option>
        </select>
      </header>

      {blocked && state && <div className="banner err" role="alert" data-testid="blocked">{t(lang, "blocked")}: {t(lang, state.canSell.reason ?? "")}</div>}
      {msg && <div className={`banner ${msg.kind}`} role="status" data-testid="msg">{msg.text}</div>}

      <main>
        <section className="cart">
          <form onSubmit={(e) => { e.preventDefault(); void addCode(code); }}>
            <input ref={input} value={code} onChange={(e) => setCode(e.target.value)} placeholder={t(lang, "scan")} aria-label={t(lang, "scan")} data-testid="scan" autoComplete="off" />
            <button type="submit" data-testid="add">{t(lang, "add")}</button>
          </form>
          {cart.length === 0 ? <p className="hint">{t(lang, "empty")}</p> : (
            <table data-testid="cart">
              <thead><tr><th>Item</th><th>{t(lang, "qty")}</th><th>Price</th><th>Total</th><th /></tr></thead>
              <tbody>
                {cart.map((l, i) => (
                  <tr key={i}>
                    <td>{l.item.name}</td>
                    <td><input className="qty" value={l.qty} inputMode="decimal" onChange={(e) => /^\d*\.?\d*$/.test(e.target.value) && setCart(cart.map((x, k) => (k === i ? { ...x, qty: e.target.value || "0" } : x)))} aria-label="quantity" /></td>
                    <td>{money(l.item.unitPrice)}</td>
                    <td>{money(new Decimal(l.item.unitPrice).mul(l.qty))}</td>
                    <td><button onClick={() => setCart(cart.filter((_, k) => k !== i))}>{t(lang, "remove")}</button></td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>

        <aside className="pay">
          <div className="total" data-testid="total">{t(lang, "total")} <b>{money(total)}</b> RWF</div>
          <label>{t(lang, "tendered")}
            <input value={tendered} inputMode="numeric" onChange={(e) => setTendered(e.target.value.replace(/\D/g, ""))} data-testid="tendered" />
          </label>
          <div className="quick">
            <button disabled={cart.length === 0} onClick={() => setTendered(total.toDecimalPlaces(0, Decimal.ROUND_UP).toString())}>{t(lang, "exact")}</button>
            {[1000, 5000, 10000, 20000].map((n) => <button key={n} onClick={() => setTendered(String(n))}>{money(String(n))}</button>)}
          </div>
          <button className="primary" disabled={cart.length === 0 || blocked || !tendered || new Decimal(tendered || 0).lt(total.toDecimalPlaces(0, Decimal.ROUND_UP))} onClick={() => void pay(tendered)} data-testid="pay-cash">{t(lang, "payCash")}</button>
          {done && (
            <div className="done" data-testid="done">
              <h3>{t(lang, "receipt")} {done.receiptNo}</h3>
              <p>{t(lang, "total")}: {money(done.total)} · {t(lang, "change")}: <b data-testid="change">{money(done.change)}</b></p>
              <p>{done.printed ? t(lang, "printed") : t(lang, "notPrinted")}</p>
              <p className="hint">{t(lang, "notFiscal")}</p>
              <button onClick={() => setDone(null)}>{t(lang, "newSale")}</button>
            </div>
          )}
        </aside>
      </main>

      {refundSale && (
        <section className="refund" data-testid="refund-panel">
          <h4>{t(lang, "refundTitle")} · {refundSale.receiptNo} <button onClick={() => setRefundSale(null)}>{t(lang, "close")}</button></h4>
          <table>
            <tbody>
              {refundSale.lines.map((l) => (
                <tr key={l.lineNo}>
                  <td>{l.name}</td>
                  <td>{Number(l.sold)} {t(lang, "sold")}, {Number(l.remaining)} {t(lang, "left")}</td>
                  <td><input className="qty" aria-label={`refund quantity line ${l.lineNo}`} data-testid={`refund-qty-${l.lineNo}`} inputMode="decimal" value={refundQty[l.lineNo] ?? ""} disabled={new Decimal(l.remaining).lte(0)}
                    onChange={(e) => /^\d*\.?\d*$/.test(e.target.value) && setRefundQty({ ...refundQty, [l.lineNo]: e.target.value })} /></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button className="primary" onClick={() => void doRefund()} data-testid="do-refund">{t(lang, "doRefund")}</button>
          {refundDone && <p data-testid="refund-done">{refundDone}</p>}
        </section>
      )}

      <section className="recent">
        <h4>{t(lang, "recent")}</h4>
        <ul data-testid="recent">
          {recent.slice(0, 5).map((r) => (
            <li key={r.seq}>{r.kind === "refund" ? `${t(lang, "refund")} ` : ""}{r.receiptNo} · {money(r.total)} RWF <span data-testid={`fiscal-${r.seq}`} className={r.fiscal === "acknowledged" ? "fiscal-ok" : "fiscal-pending"}>{r.fiscal === "acknowledged" ? `${t(lang, "fiscalOk")} #${r.fiscalReceiptNo}` : t(lang, "fiscalPending")}</span> <button onClick={() => void api(`/api/reprint/${r.seq}`, { method: "POST" })}>{t(lang, "reprint")}</button>{r.kind === "sale" && <button data-testid={`refund-${r.seq}`} disabled={blocked} onClick={() => void openRefund(r.seq)}>{t(lang, "refund")}</button>}</li>
          ))}
        </ul>
      </section>
    </div>
  );
}
