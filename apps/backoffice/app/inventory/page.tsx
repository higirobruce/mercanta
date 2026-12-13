import { get, money } from "../api";

export const dynamic = "force-dynamic";
interface V { rows: Array<{ sku: string; name: string; quantity: string; value: string }>; total: string; ledgerInventory: string; matchesLedger: boolean }
interface E { sku: string; lotCode: string; expiryDate: string; quantity: string; daysLeft: number; expired: boolean }
interface R { id: string; reference: string; supplier: string | null; receivedAt: string; total: string; createdBy: string; lines: number }
interface S { id: string; countedAt: string; note: string; createdBy: string; lines: Array<{ variance: string }> }

export default async function Inventory() {
  const [v, exp, rec, st] = await Promise.all([get<V>("/admin/stock/valuation"), get<E[]>("/admin/stock/expiry?days=30"), get<R[]>("/admin/goods-receipts"), get<S[]>("/admin/stocktakes")]);
  return (
    <>
      <h1>Inventory</h1>
      <p data-testid="valuation">Stock valuation <b>{money(v.total)}</b> RWF · ledger inventory account <b>{money(v.ledgerInventory)}</b> RWF · {v.matchesLedger ? "matches" : <b style={{ color: "#b00" }}>DOES NOT MATCH</b>}</p>
      <h2>Expiring within 30 days</h2>
      {exp.length === 0 ? <p>None.</p> : (
        <table data-testid="expiry" cellPadding={6} style={{ borderCollapse: "collapse" }}>
          <thead><tr><th align="left">SKU</th><th align="left">Lot</th><th align="left">Expiry</th><th align="right">Qty</th><th align="left"></th></tr></thead>
          <tbody>{exp.map((e) => <tr key={e.sku + e.lotCode} style={{ borderTop: "1px solid #ddd" }}><td>{e.sku}</td><td>{e.lotCode}</td><td>{e.expiryDate}</td><td align="right">{Number(e.quantity)}</td><td>{e.expired ? "EXPIRED" : `${e.daysLeft} d`}</td></tr>)}</tbody>
        </table>
      )}
      <h2>Goods receipts</h2>
      <table data-testid="receipts" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Received</th><th align="left">Reference</th><th align="left">Supplier</th><th align="right">Lines</th><th align="right">Total</th><th align="left">By</th></tr></thead>
        <tbody>{rec.map((r) => <tr key={r.id} style={{ borderTop: "1px solid #ddd" }}><td>{r.receivedAt.slice(0, 10)}</td><td>{r.reference}</td><td>{r.supplier ?? "-"}</td><td align="right">{r.lines}</td><td align="right">{money(r.total)}</td><td>{r.createdBy}</td></tr>)}</tbody>
      </table>
      <h2>Stocktakes</h2>
      <table cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Counted</th><th align="left">Note</th><th align="right">Lines</th><th align="right">With variance</th><th align="left">By</th></tr></thead>
        <tbody>{st.map((s) => <tr key={s.id} style={{ borderTop: "1px solid #ddd" }}><td>{s.countedAt.slice(0, 19)}</td><td>{s.note}</td><td align="right">{s.lines.length}</td><td align="right">{s.lines.filter((l) => Number(l.variance) !== 0).length}</td><td>{s.createdBy}</td></tr>)}</tbody>
      </table>
    </>
  );
}
