import { spawn } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { LocalStore } from "./store.js";

/** Crash safety (ADR 003, FRD M04-R02): kill -9 during a commit loop; every sale the child reported must exist, with its outbox row, and no half-commits. */
describe("local store crash safety", () => {
  it("never loses a committed sale and never leaves a sale without its outbox row (repeated SIGKILL)", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "crash-")), "till.sqlite");
    let maxReported = 0;
    for (let round = 0; round < 15; round++) {
      const child = spawn(process.execPath, ["--import", "tsx", join(import.meta.dirname, "crash-child.ts"), path], { stdio: ["ignore", "pipe", "ignore"] });
      let buf = "";
      child.stdout.on("data", (d) => {
        buf += d;
        const lines = buf.split("\n");
        buf = lines.pop() ?? "";
        for (const l of lines) maxReported = Math.max(maxReported, Number(l));
      });
      await new Promise((r) => setTimeout(r, 250 + round * 15));
      child.kill("SIGKILL");
      await new Promise((r) => child.on("exit", r));
    }
    const store = new LocalStore(path);
    const events = (store.db.prepare("SELECT COUNT(*) n, MAX(seq) m FROM sale_event").get() as { n: number; m: number });
    const outbox = (store.db.prepare("SELECT COUNT(*) n FROM outbox").get() as { n: number }).n;
    const orphans = (store.db.prepare("SELECT COUNT(*) n FROM sale_event e LEFT JOIN outbox o ON o.seq=e.seq WHERE o.seq IS NULL").get() as { n: number }).n;
    const gaps = events.m - events.n;
    expect(maxReported).toBeGreaterThan(20); // the loop did real work
    expect(events.n).toBeGreaterThanOrEqual(maxReported); // everything reported as committed is there
    expect(outbox).toBe(events.n);
    expect(orphans).toBe(0);
    expect(gaps).toBe(0); // contiguous sequence
    store.close();
  }, 60000);
});
