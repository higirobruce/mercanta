import { Inject, Injectable } from "@nestjs/common";
import { FiscalError, type FiscalProvider, type FiscalRequest, type FiscalResponse } from "@mercanta/fiscal";
import { dec, summarizeTax, uuidv7, RWF } from "@mercanta/domain";
import { PrismaService } from "../prisma.service.js";

/** RRA payment codes (S2 §4.10): 01 cash, 05 card, 06 mobile money, 07 other. A split across different kinds is sent as 07: this mapping is UNVERIFIED with RRA. */
export function paymentCodeOf(methods: string[]): "01" | "05" | "06" | "07" {
  const code = (m: string) => (m === "cash" ? "01" : m === "card" ? "05" : m.startsWith("momo") ? "06" : "07");
  const set = new Set(methods.map(code));
  return set.size === 1 ? ([...set][0] as "01" | "05" | "06" | "07") : "07";
}

export const FISCAL_PROVIDER = Symbol("FISCAL_PROVIDER");

/**
 * Submits accepted sales and refunds to the FiscalProvider and stores what the provider acknowledged.
 * A document is "fiscalized" only when a fiscal_document row exists (rule 5). Failures leave no row and are retried.
 * Refunds wait until their original sale has been fiscalized, because an NR must reference the original receipt number.
 */
@Injectable()
export class FiscalService {
  lastError: { at: string; code: string; message: string } | null = null;
  private lastRraContactAt: string | null = null;
  private reachable = true;
  private running = false;
  private timer: NodeJS.Timeout | null = null;

  constructor(@Inject(PrismaService) private readonly prisma: PrismaService, @Inject(FISCAL_PROVIDER) private readonly provider: FiscalProvider) {}

  start(intervalMs = 2000) {
    if (this.timer) return;
    this.timer = setInterval(() => { void this.fiscalizePending(); }, intervalMs);
    this.timer.unref();
  }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; }

  /** Provider health, remembering the last confirmed RRA contact so a dead provider does not reset the window. */
  async health() {
    try {
      const h = await this.provider.health();
      this.reachable = h.reachable;
      if (h.lastRraContactAt) this.lastRraContactAt = h.lastRraContactAt;
    } catch { this.reachable = false; }
    return { providerId: this.provider.id, reachable: this.reachable, lastRraContactAt: this.lastRraContactAt };
  }

  async fiscalizePending(limit = 100): Promise<{ issued: number; pending: number }> {
    if (this.running) return { issued: 0, pending: -1 };
    this.running = true;
    let issued = 0;
    try {
      await this.health();
      const sales = await this.prisma.sale.findMany({ where: { NOT: { id: { in: (await this.docIds("sale")) } } }, include: { lines: true, payments: true }, orderBy: { receivedAt: "asc" }, take: limit });
      for (const s of sales) {
        const t = summarizeTax(s.lines.map((l) => ({ taxCode: l.taxCode, taxRate: l.taxRate.toFixed(2), lineTotal: dec(l.lineTotal.toFixed(4)) })), RWF);
        if (await this.issue({ tenantId: s.tenantId, companyId: s.companyId, branchId: s.branchId, tillId: s.tillId, terminalSeq: s.terminalSeq }, "sale", s.id, {
          documentId: s.id, kind: "NS", localReceiptNo: s.receiptNo, occurredAt: s.occurredAt.toISOString(), currency: s.currency, total: s.total.toFixed(4), taxLines: t.taxSummary, paymentCode: paymentCodeOf(s.payments.map((x) => x.method)),
        })) issued++; else break; // provider trouble: stop, keep order, retry next tick
      }
      const refunds = await this.prisma.saleRefund.findMany({ where: { NOT: { id: { in: (await this.docIds("refund")) } } }, include: { lines: true, original: { include: { lines: true } } }, orderBy: { receivedAt: "asc" }, take: limit });
      for (const r of refunds) {
        const origDoc = await this.prisma.fiscalDocument.findUnique({ where: { sourceType_sourceId: { sourceType: "sale", sourceId: r.originalSaleId } } });
        if (!origDoc) continue; // original not fiscalized yet
        const rows = r.lines.map((l) => {
          const o = r.original.lines.find((x) => x.lineNo === l.saleLineNo)!;
          return { taxCode: o.taxCode, taxRate: o.taxRate.toFixed(2), lineTotal: dec(l.lineTotal.toFixed(4)) };
        });
        const t = summarizeTax(rows, RWF);
        if (await this.issue({ tenantId: r.tenantId, companyId: r.companyId, branchId: r.branchId, tillId: r.tillId, terminalSeq: r.terminalSeq }, "refund", r.id, {
          documentId: r.id, kind: "NR", localReceiptNo: r.receiptNo, originalFiscalReceiptNo: origDoc.fiscalReceiptNo, occurredAt: r.occurredAt.toISOString(), currency: r.currency, total: r.total.toFixed(4), taxLines: t.taxSummary, paymentCode: "01",
        })) issued++; else break;
      }
    } finally { this.running = false; }
    return { issued, pending: await this.pendingCount() };
  }

  private async docIds(sourceType: "sale" | "refund"): Promise<string[]> {
    return (await this.prisma.fiscalDocument.findMany({ where: { sourceType }, select: { sourceId: true } })).map((d) => d.sourceId);
  }

  async pendingCount(): Promise<number> {
    const [sales, refunds, docs] = await Promise.all([this.prisma.sale.count(), this.prisma.saleRefund.count(), this.prisma.fiscalDocument.count()]);
    return sales + refunds - docs;
  }

  private async issue(scope: { tenantId: string; companyId: string; branchId: string; tillId: string; terminalSeq: bigint }, sourceType: "sale" | "refund", sourceId: string, req: FiscalRequest): Promise<boolean> {
    let res: FiscalResponse;
    try {
      res = await this.provider.submit(req);
    } catch (e) {
      const fe = e instanceof FiscalError ? e : null;
      this.lastError = { at: new Date().toISOString(), code: fe?.code ?? "PROVIDER_UNREACHABLE", message: e instanceof Error ? e.message : String(e) };
      if (fe && !fe.retryable) {
        // A permanent refusal is an exception for a human, not an endless retry. The document stays unfiscalized.
        await this.prisma.syncConflict.create({ data: { id: uuidv7(), tillId: scope.tillId, kind: "FISCAL_REJECTED", details: { sourceType, sourceId, code: fe.code, message: fe.message } } });
      }
      return false;
    }
    await this.health();
    try {
      await this.prisma.fiscalDocument.create({
        data: {
          id: uuidv7(), ...scope, sourceType, sourceId, kind: req.kind, providerId: res.providerId, fiscalReceiptNo: res.fiscalReceiptNo, receiptCounter: res.receiptCounter,
          sdcId: res.sdcId, sdcDateTime: new Date(res.sdcDateTime), internalData: res.internalData, signature: res.signature, qrPayload: res.qrPayload,
        },
      });
    } catch (e) {
      if ((e as { code?: string }).code !== "P2002") throw e; // already stored by a concurrent run
    }
    return true;
  }

  /** Documents for one till after a cursor, plus provider health: what the till needs to print fiscal copies and drive its fiscal window. */
  async forTill(tillId: string, after: number) {
    const docs = await this.prisma.fiscalDocument.findMany({ where: { tillId, seqNo: { gt: BigInt(after) } }, orderBy: { seqNo: "asc" }, take: 200 });
    const h = await this.health();
    return {
      serverTime: new Date().toISOString(),
      provider: h,
      documents: docs.map((d) => ({
        cursor: Number(d.seqNo), terminalSeq: Number(d.terminalSeq), sourceType: d.sourceType, kind: d.kind, fiscalReceiptNo: d.fiscalReceiptNo, receiptCounter: d.receiptCounter,
        sdcId: d.sdcId, sdcDateTime: d.sdcDateTime.toISOString(), internalData: d.internalData, signature: d.signature, qrPayload: d.qrPayload,
      })),
    };
  }
}
