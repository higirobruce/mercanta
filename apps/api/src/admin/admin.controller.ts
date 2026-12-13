import { Controller, Inject, Get, NotFoundException, Param, Query, UseGuards } from "@nestjs/common";
import { AdminGuard } from "../auth.js";
import { PrismaService } from "../prisma.service.js";

const dec = (v: { toFixed(n: number): string }, n = 4) => v.toFixed(n);

@Controller("admin")
@UseGuards(AdminGuard)
export class AdminController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  @Get("sales")
  async sales(@Query("limit") limit = "50") {
    const rows = await this.prisma.sale.findMany({ orderBy: { occurredAt: "desc" }, take: Math.min(200, Number(limit) || 50) });
    return rows.map((s) => ({ id: s.id, receiptNo: s.receiptNo, tillId: s.tillId, cashierId: s.cashierId, occurredAt: s.occurredAt, receivedAt: s.receivedAt, total: dec(s.total), taxTotal: dec(s.taxTotal), currency: s.currency }));
  }

  @Get("sales/:id")
  async sale(@Param("id") id: string) {
    const s = await this.prisma.sale.findUnique({ where: { id }, include: { lines: { orderBy: { lineNo: "asc" } }, payments: true } });
    if (!s) throw new NotFoundException({ code: "SALE_NOT_FOUND" });
    const movements = await this.prisma.stockMovement.findMany({ where: { sourceType: "sale", sourceId: id }, orderBy: { occurredAt: "asc" } });
    const conflicts = await this.prisma.syncConflict.findMany({ where: { tillId: s.tillId, details: { path: ["saleId"], equals: id } } });
    return {
      id: s.id, receiptNo: s.receiptNo, tillId: s.tillId, cashierId: s.cashierId, occurredAt: s.occurredAt, receivedAt: s.receivedAt, currency: s.currency,
      subtotal: dec(s.subtotal), taxTotal: dec(s.taxTotal), total: dec(s.total),
      flags: conflicts.map((c) => c.kind),
      fiscalStatus: "not_submitted", // fiscal lifecycle arrives in Slice 3; never shown as fiscalized
      lines: s.lines.map((l) => ({ lineNo: l.lineNo, sku: l.sku, name: l.name, unit: l.unit, quantity: dec(l.quantity, 6), unitPrice: dec(l.unitPrice), taxCode: l.taxCode, taxRate: dec(l.taxRate, 2), lineTotal: dec(l.lineTotal) })),
      payments: s.payments.map((p) => ({ method: p.method, amount: dec(p.amount), tendered: dec(p.tendered), change: dec(p.change) })),
      movements: movements.map((m) => ({ id: m.id, productId: m.productId, locationId: m.locationId, quantity: dec(m.quantity, 6), type: m.movementType, occurredAt: m.occurredAt })),
    };
  }

  @Get("stock/movements")
  async movements(@Query("productId") productId?: string, @Query("limit") limit = "100") {
    const rows = await this.prisma.stockMovement.findMany({ where: productId ? { productId } : {}, orderBy: { occurredAt: "desc" }, take: Math.min(500, Number(limit) || 100) });
    return rows.map((m) => ({ id: m.id, productId: m.productId, locationId: m.locationId, quantity: dec(m.quantity, 6), type: m.movementType, sourceType: m.sourceType, sourceId: m.sourceId, occurredAt: m.occurredAt }));
  }

  @Get("stock/balances")
  async balances() {
    const rows = await this.prisma.$queryRaw<{ product_id: string; location_id: string; quantity: { toFixed(n: number): string }; sku: string; names: Record<string, string> }[]>`
      SELECT b.product_id, b.location_id, b.quantity, p.sku, p.names FROM stock_balance b JOIN product p ON p.id = b.product_id ORDER BY p.sku`;
    return rows.map((r) => ({ productId: r.product_id, locationId: r.location_id, sku: r.sku, name: r.names.en ?? r.sku, quantity: dec(r.quantity, 6) }));
  }

  @Get("tills")
  async tills() {
    const t = await this.prisma.till.findMany();
    return t.map((x) => ({ id: x.id, name: x.name, lastAckedSeq: Number(x.lastAckedSeq), lastSyncAt: x.lastSyncAt }));
  }

  @Get("conflicts")
  conflicts() {
    return this.prisma.syncConflict.findMany({ orderBy: { createdAt: "desc" }, take: 100 });
  }
}
