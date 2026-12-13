// Test helper: commits sales in a tight loop and reports each committed seq on stdout, until killed.
import { LocalStore } from "./store.js";
const store = new LocalStore(process.argv[2]!);
let i = 0;
for (;;) {
  const seq = store.commitSale((s) => ({ eventId: `00000000-0000-7000-8000-${String(s).padStart(12, "0")}`, payload: { n: ++i }, occurredAt: new Date().toISOString() }), new Date().toISOString());
  process.stdout.write(`${seq}\n`);
}
