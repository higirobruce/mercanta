import { get, money } from "../api";
import { setPrice } from "./actions";

export const dynamic = "force-dynamic";
interface P { id: string; sku: string; name: string; unit: string; taxCode: string; unitPrice: string; unitCost: string; onHand: string; trackExpiry: boolean; isStocked: boolean }

export default async function Products() {
  const rows = await get<P[]>("/admin/products");
  return (
    <>
      <h1>Products and prices</h1>
      <p>Price changes reach tills on their next sync; receipts already issued keep their price. Cost is derived from goods receipts (weighted average) and cannot be typed in.</p>
      <table data-testid="products" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">SKU</th><th align="left">Name</th><th align="left">Tax</th><th align="right">On hand</th><th align="right">Avg cost</th><th align="right">Price</th><th align="left">New price</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.id} style={{ borderTop: "1px solid #ddd" }}>
              <td>{p.sku}{p.trackExpiry ? " (expiry)" : ""}</td><td>{p.name}</td><td>{p.taxCode}</td>
              <td align="right">{Number(p.onHand)}</td><td align="right">{money(p.unitCost)}</td><td align="right" data-testid={`price-${p.sku}`}>{money(p.unitPrice)}</td>
              <td><form action={setPrice}><input type="hidden" name="id" value={p.id} /><input name="unitPrice" inputMode="decimal" size={8} required pattern="\d+(\.\d{1,4})?" aria-label={`new price for ${p.sku}`} /> <button type="submit">Save</button></form></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}
