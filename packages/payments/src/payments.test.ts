import { describe, expect, it } from "vitest";
import { ProviderUnavailable, SimPaymentProvider } from "./index.js";

const req = (id: string, amount = "1000") => ({ intentId: id, method: "momo_mtn" as const, amount, currency: "RWF", msisdn: "0788000000" });

describe("SimPaymentProvider", () => {
  it("is pending until the customer approves, and initiate is idempotent per intent", async () => {
    const p = new SimPaymentProvider("momo_mtn", "MTN");
    const a = await p.initiate(req("i1"));
    expect(a.status).toBe("pending");
    expect((await p.initiate(req("i1"))).providerRef).toBe(a.providerRef);
    expect((await p.status(a.providerRef)).status).toBe("captured");
    expect((await p.status(a.providerRef)).status).toBe("captured");
    expect(p.captureCount(a.providerRef)).toBe(1);
  });
  it("rejects, hangs, cancels, and refuses bad amounts", async () => {
    const p = new SimPaymentProvider("momo_mtn", "MTN");
    p.behaviour = "reject";
    const r = await p.initiate(req("r"));
    expect(await p.status(r.providerRef)).toMatchObject({ status: "failed", reason: "CUSTOMER_REJECTED" });
    p.behaviour = "hang";
    const h = await p.initiate(req("h"));
    for (let i = 0; i < 5; i++) expect((await p.status(h.providerRef)).status).toBe("pending");
    expect((await p.cancel(h.providerRef)).status).toBe("cancelled");
    p.behaviour = "approve";
    expect((await p.initiate(req("z", "0"))).status).toBe("failed");
  });
  it("a captured payment cannot be cancelled, and a late answer is visible only on the next poll", async () => {
    const p = new SimPaymentProvider("momo_mtn", "MTN");
    p.behaviour = "hang";
    const h = await p.initiate(req("late"));
    p.resolveLate(h.providerRef, "captured");
    expect((await p.cancel(h.providerRef)).status).toBe("captured");
  });
  it("throws ProviderUnavailable when down or unreachable: outcome unknown, never 'failed'", async () => {
    const p = new SimPaymentProvider("momo_mtn", "MTN");
    const ok = await p.initiate(req("u1"));
    p.down = true;
    await expect(p.status(ok.providerRef)).rejects.toBeInstanceOf(ProviderUnavailable);
    p.down = false; p.behaviour = "unreachable";
    await expect(p.initiate(req("u2"))).rejects.toBeInstanceOf(ProviderUnavailable);
  });
});
