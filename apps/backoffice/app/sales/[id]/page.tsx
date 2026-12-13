import { get, money } from "../../api";

export const dynamic = "force-dynamic";
interface Detail {
  id: string; receiptNo: string; tillId: string; cashierId: string; occurredAt: string; receivedAt: string; currency: string; subtotal: string; taxTotal: string; total: string; fiscalStatus: string; fiscal: { kind: string; fiscalReceiptNo: number; receiptCounter: string; sdcId: string; sdcDateTime: string; signature: string } | null; flags: string[];
  lines: { lineNo: number; sku: string; name: string; unit: string; quantity: string; unitPrice: string; taxCode: string; lineTotal: string }[];
  payments: { method: string; amount: string; tendered: string; change: string }[];
  refunds: { id: string; receiptNo: string; total: string; occurredAt: string; lines: { lineNo: number; quantity: string; lineTotal: string }[] }[];
  journal: { id: string; postingType: string; lines: { account: string; debit: string; credit: string }[] }[];
  movements: { id: string; productId: string; quantity: string; type: string; occurredAt: string }[];
}

export default async function SaleDetail({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const s = await get<Detail>(`/admin/sales/${id}`);
  return (
    <>
      <h1>Receipt {s.receiptNo}</h1>
      <p>Cashier {s.cashierId} · till {s.tillId.slice(0, 8)} · received {s.receivedAt}</p>
      <p data-testid="fiscal">Fiscal status: <b>{s.fiscalStatus.replace("_", " ")}</b> (shown as acknowledged only when the provider's response is stored)</p>
      {s.fiscal && <p data-testid="fiscal-doc">{s.fiscal.kind} #{s.fiscal.fiscalReceiptNo} · {s.fiscal.receiptCounter} · SDC {s.fiscal.sdcId} · {s.fiscal.sdcDateTime.slice(0, 19)} · signature <code>{s.fiscal.signature}</code></p>}
      {s.flags.length > 0 && <p style={{ color: "#b42318" }} data-testid="flags">Exceptions: {s.flags.join(", ")}</p>}
      <h3>Lines (snapshot at time of sale)</h3>
      <table data-testid="lines" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">SKU</th><th align="left">Name</th><th align="right">Qty</th><th align="right">Price</th><th>Tax</th><th align="right">Total</th></tr></thead>
        <tbody>{s.lines.map((l) => <tr key={l.lineNo}><td>{l.sku}</td><td>{l.name}</td><td align="right">{Number(l.quantity)} {l.unit}</td><td align="right">{money(l.unitPrice)}</td><td align="center">{l.taxCode}</td><td align="right">{money(l.lineTotal)}</td></tr>)}</tbody>
      </table>
      <p>Total <b>{money(s.total)}</b> {s.currency} (tax {money(s.taxTotal)}) · paid {s.payments.map((p) => `${p.method} ${money(p.tendered)} change ${money(p.change)}`).join(", ")}</p>
      {s.refunds.length > 0 && (
        <>
          <h3>Refunds (cancellations referencing this receipt)</h3>
          <ul data-testid="refunds">{s.refunds.map((r) => <li key={r.id}>{r.receiptNo}: {money(r.total)} {s.currency} — {r.lines.map((l) => `line ${l.lineNo} x ${Number(l.quantity)}`).join(", ")}</li>)}</ul>
        </>
      )}
      <h3>Stock ledger movements</h3>
      <table data-testid="movements" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Type</th><th align="left">Product</th><th align="right">Quantity</th><th align="left">Time</th></tr></thead>
        <tbody>{s.movements.map((m) => <tr key={m.id}><td>{m.type}</td><td>{m.productId.slice(-6)}</td><td align="right">{Number(m.quantity)}</td><td>{m.occurredAt}</td></tr>)}</tbody>
      </table>
      <h3>Journal postings</h3>
      <ul data-testid="journal">{s.journal.map((j) => <li key={j.id}><b>{j.postingType}</b>: {j.lines.map((l) => `${l.account} ${Number(l.debit) > 0 ? "Dr " + money(l.debit) : "Cr " + money(l.credit)}`).join(" · ")}</li>)}</ul>
    </>
  );
}
