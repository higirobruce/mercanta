import { get, money } from "../api";

export const dynamic = "force-dynamic";
interface TB { rows: { code: string; name: string; type: string; debit: string; credit: string; balance: string }[]; totalDebit: string; totalCredit: string; balanced: boolean }
interface Entry { id: string; postingType: string; sourceType: string; postedAt: string; lines: { account: string; debit: string; credit: string }[] }

export default async function Ledger() {
  const [tb, entries] = await Promise.all([get<TB>("/admin/trial-balance"), get<Entry[]>("/admin/journal?limit=50")]);
  return (
    <>
      <h1>Ledger</h1>
      <p data-testid="balanced" style={{ color: tb.balanced ? "#067647" : "#b42318" }}>
        Trial balance: debits {money(tb.totalDebit)} {tb.balanced ? "=" : "≠"} credits {money(tb.totalCredit)} {tb.balanced ? "(balanced)" : "(UNBALANCED)"}
      </p>
      <table data-testid="trial-balance" cellPadding={6} style={{ borderCollapse: "collapse" }}>
        <thead><tr><th align="left">Account</th><th align="left">Name</th><th align="right">Debit</th><th align="right">Credit</th><th align="right">Balance</th></tr></thead>
        <tbody>{tb.rows.map((r) => <tr key={r.code} style={{ borderTop: "1px solid #ddd" }}><td>{r.code}</td><td>{r.name}</td><td align="right">{money(r.debit)}</td><td align="right">{money(r.credit)}</td><td align="right">{money(r.balance)}</td></tr>)}</tbody>
      </table>
      <h3>Recent journal entries</h3>
      <ul data-testid="journal">
        {entries.map((e) => (
          <li key={e.id}><b>{e.postingType}</b> ({e.sourceType}) {e.postedAt.slice(0, 19)}: {e.lines.map((l) => `${l.account} ${Number(l.debit) > 0 ? "Dr " + money(l.debit) : "Cr " + money(l.credit)}`).join(" · ")}</li>
        ))}
      </ul>
    </>
  );
}
