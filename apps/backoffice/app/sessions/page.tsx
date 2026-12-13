import { get } from "../api";

export const dynamic = "force-dynamic";
interface S { id: string; tillId: string; cashierId: string; openedAt: string; openingFloat: string; closedAt: string | null; counted: string | null; expected: string | null; variance: string | null }
interface C { id: string; name: string; role: string; active: boolean; version: number; revokedAt: string | null }

export default async function Sessions() {
  const [rows, cashiers] = await Promise.all([get<S[]>("/admin/sessions"), get<C[]>("/admin/cashiers")]);
  const name = (id: string) => cashiers.find((c) => c.id === id)?.name ?? id;
  return (
    <>
      <h1>Till sessions</h1>
      <p>Expected cash is recomputed on the server from synced sales, refunds and cash movements; a non-zero variance is posted to account 5200 (cash over/short).</p>
      <table data-testid="sessions" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Opened</th><th align="left">Till</th><th align="left">Cashier</th><th align="right">Float</th><th align="right">Expected</th><th align="right">Counted</th><th align="right">Variance</th><th align="left">Status</th></tr></thead>
        <tbody>{rows.map((s) => <tr key={s.id} style={{ borderTop: "1px solid #ddd" }}><td>{s.openedAt.slice(0, 19)}</td><td>{s.tillId.slice(-2)}</td><td>{name(s.cashierId)}</td><td align="right">{s.openingFloat}</td><td align="right">{s.expected ?? "-"}</td><td align="right">{s.counted ?? "-"}</td><td align="right">{s.variance ?? "-"}</td><td>{s.closedAt ? "closed" : "open"}</td></tr>)}</tbody>
      </table>
      <h2>Cashiers</h2>
      <table cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Name</th><th align="left">Role</th><th align="left">Status</th><th align="left">Credential version</th></tr></thead>
        <tbody>{cashiers.map((c) => <tr key={c.id} style={{ borderTop: "1px solid #ddd" }}><td>{c.name}</td><td>{c.role}</td><td>{c.active ? "active" : `revoked ${c.revokedAt?.slice(0, 19) ?? ""}`}</td><td>{c.version}</td></tr>)}</tbody>
      </table>
    </>
  );
}
