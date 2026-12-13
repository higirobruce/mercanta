import { get } from "../api";

export const dynamic = "force-dynamic";
interface A { id: string; at: string; actor: string; action: string; entityType: string; entityId: string; before: unknown; after: unknown }

export default async function Audit() {
  const rows = await get<A[]>("/admin/audit?limit=200");
  return (
    <>
      <h1>Audit log</h1>
      <p>Who changed what. Append-only. PINs are never recorded.</p>
      <table data-testid="audit" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">When</th><th align="left">Actor</th><th align="left">Action</th><th align="left">Entity</th><th align="left">Before</th><th align="left">After</th></tr></thead>
        <tbody>{rows.map((a) => <tr key={a.id} style={{ borderTop: "1px solid #ddd" }}><td>{a.at.slice(0, 19)}</td><td>{a.actor}</td><td>{a.action}</td><td>{a.entityType} {a.entityId.slice(0, 8)}</td><td><code>{a.before ? JSON.stringify(a.before) : ""}</code></td><td><code>{a.after ? JSON.stringify(a.after) : ""}</code></td></tr>)}</tbody>
      </table>
    </>
  );
}
