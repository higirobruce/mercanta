import { get } from "../api";

export const dynamic = "force-dynamic";
interface Bal { productId: string; sku: string; name: string; quantity: string }

export default async function Stock() {
  const bal = await get<Bal[]>("/admin/stock/balances");
  return (
    <>
      <h1>Stock on hand (derived from the ledger)</h1>
      <table data-testid="balances" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">SKU</th><th align="left">Name</th><th align="right">On hand</th></tr></thead>
        <tbody>{bal.map((b) => <tr key={b.productId} style={{ borderTop: "1px solid #ddd", color: Number(b.quantity) < 0 ? "#b42318" : undefined }}><td>{b.sku}</td><td>{b.name}</td><td align="right">{Number(b.quantity)}</td></tr>)}</tbody>
      </table>
    </>
  );
}
