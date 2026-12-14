import type { ReactNode } from "react";

export const metadata = { title: "Mercanta Back Office" };

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body style={{ fontFamily: "system-ui, sans-serif", margin: 0, color: "#1b1f24" }}>
        <nav style={{ display: "flex", gap: 16, padding: "12px 20px", background: "#101828", color: "#fff" }}>
          <strong>Mercanta</strong>
          <a style={{ color: "#fff" }} href="/">Sales</a>
          <a style={{ color: "#fff" }} href="/stock">Stock</a>
          <a style={{ color: "#fff" }} href="/ledger">Ledger</a>
          <a style={{ color: "#fff" }} href="/products">Products</a>
          <a style={{ color: "#fff" }} href="/inventory">Inventory</a>
          <a style={{ color: "#fff" }} href="/sessions">Sessions</a>
          <a style={{ color: "#fff" }} href="/audit">Audit</a>
          <a style={{ color: "#fff" }} href="/fiscal">Fiscal</a>
          <a style={{ color: "#fff" }} href="/payments">Payments</a>
          <a style={{ color: "#fff" }} href="/conflicts">Exceptions</a>
        </nav>
        <div style={{ padding: 20 }}>{children}</div>
      </body>
    </html>
  );
}
