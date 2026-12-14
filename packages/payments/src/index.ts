/**
 * PaymentProvider: the only way Mercanta talks to a mobile-money or card gateway (FRD M08).
 * Only simulators exist. Nothing here has been tested against MTN, Airtel or any real acquirer.
 */
export type PaymentMethod = "momo_mtn" | "momo_airtel" | "card";
export const PAYMENT_METHODS: PaymentMethod[] = ["momo_mtn", "momo_airtel", "card"];

/** Provider-side truth. "pending" means the customer has not answered yet. */
export type ProviderStatus = "pending" | "captured" | "failed" | "cancelled";
export interface ProviderState { providerRef: string; status: ProviderStatus; reason?: string }

export interface PaymentRequest {
  /** Our intent id: the idempotency key towards the provider. */
  intentId: string;
  method: PaymentMethod;
  amount: string;
  currency: string;
  /** Customer phone for mobile money. */
  msisdn?: string;
}

/** The gateway did not answer in time or is unreachable. The outcome is UNKNOWN: it must never be treated as paid or as failed. */
export class ProviderUnavailable extends Error {}

export interface PaymentProvider {
  readonly id: string;
  /** Idempotent per intentId. */
  initiate(req: PaymentRequest): Promise<ProviderState>;
  status(providerRef: string): Promise<ProviderState>;
  /** Only effective while pending. A captured payment cannot be cancelled here (that is a refund, out of scope). */
  cancel(providerRef: string): Promise<ProviderState>;
}

export type SimBehaviour = "approve" | "reject" | "hang" | "unreachable";

/** Scriptable gateway simulator. Default: pending at initiate, captured on the first status poll. */
export class SimPaymentProvider implements PaymentProvider {
  /** What happens to the NEXT initiated payment(s). Tests and demos flip this. */
  behaviour: SimBehaviour = "approve";
  /** Status polls needed before an approving customer's payment shows as captured. */
  pollsToCapture = 1;
  /** Whole gateway down: every call throws ProviderUnavailable. */
  down = false;
  private readonly byRef = new Map<string, { state: ProviderState; behaviour: SimBehaviour; polls: number; req: PaymentRequest }>();
  private readonly byIntent = new Map<string, string>();
  private n = 0;

  constructor(readonly id: string, private readonly prefix = id.toUpperCase().slice(0, 4)) {}

  private guard() { if (this.down) throw new ProviderUnavailable(`${this.id} unreachable`); }

  async initiate(req: PaymentRequest): Promise<ProviderState> {
    this.guard();
    const prior = this.byIntent.get(req.intentId);
    if (prior) return this.byRef.get(prior)!.state;
    if (this.behaviour === "unreachable") throw new ProviderUnavailable("gateway timeout");
    if (!/^\d+(\.\d+)?$/.test(req.amount) || Number(req.amount) <= 0) {
      const ref = `${this.prefix}-${++this.n}`;
      const st: ProviderState = { providerRef: ref, status: "failed", reason: "INVALID_AMOUNT" };
      this.byRef.set(ref, { state: st, behaviour: "reject", polls: 0, req });
      this.byIntent.set(req.intentId, ref);
      return st;
    }
    const ref = `${this.prefix}-${++this.n}`;
    const st: ProviderState = { providerRef: ref, status: "pending" };
    this.byRef.set(ref, { state: st, behaviour: this.behaviour, polls: 0, req });
    this.byIntent.set(req.intentId, ref);
    return st;
  }

  async status(providerRef: string): Promise<ProviderState> {
    this.guard();
    const e = this.byRef.get(providerRef);
    if (!e) throw new Error(`unknown provider reference ${providerRef}`);
    if (e.state.status === "pending") {
      e.polls += 1;
      if (e.behaviour === "reject") e.state = { ...e.state, status: "failed", reason: "CUSTOMER_REJECTED" };
      else if (e.behaviour === "approve" && e.polls >= this.pollsToCapture) e.state = { ...e.state, status: "captured" };
    }
    return e.state;
  }

  async cancel(providerRef: string): Promise<ProviderState> {
    this.guard();
    const e = this.byRef.get(providerRef);
    if (!e) throw new Error(`unknown provider reference ${providerRef}`);
    if (e.state.status === "pending") e.state = { ...e.state, status: "cancelled" };
    return e.state;
  }

  /** Simulates the customer answering late (after our timeout): the gateway's truth changes without us asking. */
  resolveLate(providerRef: string, outcome: "captured" | "failed"): void {
    const e = this.byRef.get(providerRef);
    if (e && e.state.status === "pending") e.state = { ...e.state, status: outcome, ...(outcome === "failed" ? { reason: "CUSTOMER_REJECTED" } : {}) };
  }
  captureCount(providerRef: string): number { return this.byRef.get(providerRef)?.state.status === "captured" ? 1 : 0; }
}

/** The default set of simulators, one per method. */
export function simulators(): Record<PaymentMethod, SimPaymentProvider> {
  return { momo_mtn: new SimPaymentProvider("momo_mtn", "MTN"), momo_airtel: new SimPaymentProvider("momo_airtel", "AIRT"), card: new SimPaymentProvider("card", "CARD") };
}
