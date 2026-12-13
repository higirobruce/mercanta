import { get } from "../api";

export const dynamic = "force-dynamic";
interface C { id: string; tillId: string; kind: string; details: unknown; createdAt: string; resolvedAt: string | null }

export default async function Conflicts() {
  const rows = await get<C[]>("/admin/conflicts");
  return (
    <>
      <h1>Sync exceptions</h1>
      <p>OVERSOLD means a till sold stock that was no longer there when it synchronised. The sale is never edited; resolve it with a ledgered adjustment (POST /admin/conflicts/:id/resolve).</p>
      <table data-testid="conflicts" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">When</th><th align="left">Kind</th><th align="left">Till</th><th align="left">Status</th><th align="left">Details</th></tr></thead>
        <tbody>{rows.map((c) => <tr key={c.id} style={{ borderTop: "1px solid #ddd" }}><td>{c.createdAt.slice(0, 19)}</td><td>{c.kind}</td><td>{c.tillId.slice(-2)}</td><td>{c.resolvedAt ? "resolved" : "open"}</td><td><code>{JSON.stringify(c.details)}</code></td></tr>)}</tbody>
      </table>
      {rows.length === 0 && <p>No exceptions.</p>}
    </>
  );
}
