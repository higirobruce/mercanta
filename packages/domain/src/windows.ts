/**
 * Offline operational window and fiscal window (ADR 007).
 * Pure functions of timestamps so they are testable and identical on till and server.
 */
export type WindowState = "ok" | "warn" | "critical" | "expired";

export interface WindowStatus {
  state: WindowState;
  elapsedMs: number;
  remainingMs: number;
}

export interface WindowConfig {
  limitHours: number;
  /** Fractions of the window at which state becomes warn / critical. */
  warnAt: number;
  criticalAt: number;
}

/** Defaults from ADR 007: operational 72 h (warn 50%, critical 80%); fiscal 24 h (warn at 20 h = 83%, critical at 22 h). */
export const OPERATIONAL_WINDOW: WindowConfig = { limitHours: 72, warnAt: 0.5, criticalAt: 0.8 };
export const FISCAL_WINDOW: WindowConfig = { limitHours: 24, warnAt: 20 / 24, criticalAt: 22 / 24 };

export function windowStatus(lastConfirmedAtMs: number | null, nowMs: number, cfg: WindowConfig): WindowStatus {
  const limit = cfg.limitHours * 3_600_000;
  if (lastConfirmedAtMs === null) return { state: "expired", elapsedMs: limit, remainingMs: 0 };
  const elapsed = Math.max(0, nowMs - lastConfirmedAtMs);
  const remaining = Math.max(0, limit - elapsed);
  const frac = elapsed / limit;
  const state: WindowState = frac >= 1 ? "expired" : frac >= cfg.criticalAt ? "critical" : frac >= cfg.warnAt ? "warn" : "ok";
  return { state, elapsedMs: elapsed, remainingMs: remaining };
}

export type SaleBlock = { blocked: false } | { blocked: true; reason: "OPERATIONAL_WINDOW_EXPIRED" | "FISCAL_WINDOW_EXPIRED" };

/** Normal sales stop when either window expires (owner decision Q1 = block). */
export function canSell(
  nowMs: number,
  lastSyncAtMs: number | null,
  lastFiscalConfirmAtMs: number | null,
  opts: { operational?: WindowConfig; fiscal?: WindowConfig; fiscalRequired?: boolean } = {},
): SaleBlock {
  const op = windowStatus(lastSyncAtMs, nowMs, opts.operational ?? OPERATIONAL_WINDOW);
  if (op.state === "expired") return { blocked: true, reason: "OPERATIONAL_WINDOW_EXPIRED" };
  if (opts.fiscalRequired) {
    const fi = windowStatus(lastFiscalConfirmAtMs, nowMs, opts.fiscal ?? FISCAL_WINDOW);
    if (fi.state === "expired") return { blocked: true, reason: "FISCAL_WINDOW_EXPIRED" };
  }
  return { blocked: false };
}
