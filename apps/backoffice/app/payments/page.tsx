import { revalidatePath } from "next/cache";
import { get, money, send } from "../api";

export const dynamic = "force-dynamic";
interface I { intentId: string; method: string; amount: string; status: string; reference: string | null; reason: string | null; tillId: string; msisdn: string | null; createdAt: string }

async function reconcile(form: FormData) {
  "use server";
  await send("POST", `/admin/payments/${String(form.get("id"))}/reconcile`, { cancelIfPending: form.get("cancel") === "1" });
  revalidatePath("/payments");
}

export default async function Payments() {
  const rows = await get<I[]>("/admin/payments");
  const unused = await get<I[]>("/admin/payments/unused");
  const open = rows.filter((r) => r.status === "pending_reconcile" || r.status === "pending" || r.status === "initiated");
  return (
    <>
      <h1>Payments</h1>
      <p>Simulated gateways only. A timeout is never treated as paid: it stays <b>pending_reconcile</b> until the provider's answer is fetched here.</p>
      <h2>Needs attention ({open.length})</h2>
      <table data-testid="payments-open" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">When</th><th align="left">Method</th><th align="right">Amount</th><th align="left">Status</th><th align="left">Reason</th><th align="left">Till</th><th /></tr></thead>
        <tbody>{open.map((r) => (
          <tr key={r.intentId} style={{ borderTop: "1px solid #ddd" }}>
            <td>{r.createdAt.slice(0, 19)}</td><td>{r.method}</td><td align="right">{money(r.amount)}</td><td>{r.status}</td><td>{r.reason ?? ""}</td><td>{r.tillId.slice(-2)}</td>
            <td>{r.reference && <form action={reconcile}><input type="hidden" name="id" value={r.intentId} /><button data-testid={`reconcile-${r.intentId}`}>Ask provider</button> <button name="cancel" value="1">Ask provider, cancel if pending</button></form>}</td>
          </tr>))}</tbody>
      </table>
      {open.length === 0 && <p>Nothing to reconcile.</p>}
      <h2>Captured money with no sale ({unused.length})</h2>
      <p>The customer paid but no sale references the payment (for example the till crashed). Refund the customer or complete the sale; this is never auto-resolved.</p>
      <table data-testid="payments-unused" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <tbody>{unused.map((r) => <tr key={r.intentId} style={{ borderTop: "1px solid #ddd" }}><td>{r.createdAt.slice(0, 19)}</td><td>{r.method}</td><td align="right">{money(r.amount)}</td><td>{r.reference}</td><td>{r.tillId.slice(-2)}</td></tr>)}</tbody>
      </table>
      <h2>Recent payments</h2>
      <table data-testid="payments-all" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">When</th><th align="left">Method</th><th align="right">Amount</th><th align="left">Status</th><th align="left">Reference</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.intentId} style={{ borderTop: "1px solid #ddd" }}><td>{r.createdAt.slice(0, 19)}</td><td>{r.method}</td><td align="right">{money(r.amount)}</td><td>{r.status}</td><td>{r.reference ?? ""}</td></tr>)}</tbody>
      </table>
    </>
  );
}
