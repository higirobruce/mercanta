import { get } from "../api";

export const dynamic = "force-dynamic";
interface F { provider: { providerId: string; reachable: boolean; lastRraContactAt: string | null }; pending: number; lastError: { at: string; code: string; message: string } | null; note: string; recent: Array<{ fiscalReceiptNo: number; receiptCounter: string; kind: string; sourceType: string; sourceId: string; sdcDateTime: string }> }

export default async function Fiscal() {
  const f = await get<F>("/admin/fiscal");
  const age = f.provider.lastRraContactAt ? Math.round((Date.now() - Date.parse(f.provider.lastRraContactAt)) / 60000) : null;
  return (
    <>
      <h1>Fiscal</h1>
      <p data-testid="fiscal-note"><b>{f.note}</b> Nothing here is an RRA-approved fiscal document.</p>
      <p>Provider <b>{f.provider.providerId}</b>: <span data-testid="fiscal-reachable">{f.provider.reachable ? "reachable" : "UNREACHABLE"}</span>. Last RRA contact: {f.provider.lastRraContactAt ? `${f.provider.lastRraContactAt.slice(0, 19)} (${age} min ago; the 24 h fiscal window runs from here)` : "never"}.</p>
      <p>Unfiscalized documents: <b data-testid="fiscal-pending-count">{f.pending}</b>{f.lastError && <> · last error {f.lastError.at.slice(0, 19)} <code>{f.lastError.code}</code> {f.lastError.message}</>}</p>
      <table data-testid="fiscal-docs" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Receipt</th><th align="left">Counter</th><th align="left">Kind</th><th align="left">Source</th><th align="left">Provider time</th></tr></thead>
        <tbody>{f.recent.map((d) => <tr key={d.sourceId} style={{ borderTop: "1px solid #ddd" }}><td>{d.fiscalReceiptNo}</td><td>{d.receiptCounter}</td><td>{d.kind}</td><td>{d.sourceType}</td><td>{d.sdcDateTime.slice(0, 19)}</td></tr>)}</tbody>
      </table>
    </>
  );
}
