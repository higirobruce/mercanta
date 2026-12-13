import { get, money } from "./api";

export const dynamic = "force-dynamic";
interface Sale { id: string; receiptNo: string; tillId: string; occurredAt: string; receivedAt: string; total: string; currency: string }
interface Till { id: string; name: string; lastAckedSeq: number; lastSyncAt: string | null }

export default async function Sales() {
  const [sales, tills] = await Promise.all([get<Sale[]>("/admin/sales"), get<Till[]>("/admin/tills")]);
  return (
    <>
      <h1>Sales</h1>
      <h3>Tills</h3>
      <ul data-testid="tills">
        {tills.map((t) => <li key={t.id}>{t.name}: acknowledged through #{t.lastAckedSeq}, last sync {t.lastSyncAt ?? "never"}</li>)}
      </ul>
      <table data-testid="sales" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Receipt</th><th align="left">Time</th><th align="right">Total ({sales[0]?.currency ?? "RWF"})</th></tr></thead>
        <tbody>
          {sales.map((s) => (
            <tr key={s.id} style={{ borderTop: "1px solid #ddd" }}>
              <td><a href={`/sales/${s.id}`}>{s.receiptNo}</a></td>
              <td>{new Date(s.occurredAt).toISOString().replace("T", " ").slice(0, 19)} UTC</td>
              <td align="right">{money(s.total)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {sales.length === 0 && <p>No sales synchronised yet.</p>}
    </>
  );
}
