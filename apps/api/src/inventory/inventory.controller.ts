import { BadRequestException, Body, ConflictException, Controller, Get, Inject, NotFoundException, Param, Patch, Post, Query, Req, UseGuards } from "@nestjs/common";
import { Prisma } from "@prisma/client";
import { costOf, postAdjustment, postGoodsReceipt, uuidv7, weightedAverageCost } from "@mercanta/domain";
import { AdminGuard } from "../auth.js";
import { postJournal } from "../finance/posting.js";
import { PrismaService } from "../prisma.service.js";

const QTY = /^\d+(\.\d{1,6})?$/;
const MONEY = /^\d+(\.\d{1,4})?$/;
const bad = (code: string, detail: string) => new BadRequestException({ code, detail });
type Tx = Prisma.TransactionClient;
type Actor = { user?: { sub?: string } };
const fmtReceipt = (r: { total: Prisma.Decimal; lines: Array<{ quantity: Prisma.Decimal; unitCost: Prisma.Decimal }> } & Record<string, unknown>, extra: object = {}) =>
  ({ ...r, total: r.total.toFixed(4), lines: r.lines.map((l) => ({ ...l, quantity: l.quantity.toFixed(6), unitCost: l.unitCost.toFixed(4) })), ...extra });
const fmtStocktake = (s: { lines: Array<{ systemQty: Prisma.Decimal; countedQty: Prisma.Decimal; variance: Prisma.Decimal; unitCost: Prisma.Decimal }> } & Record<string, unknown>, extra: object = {}) =>
  ({ ...s, lines: s.lines.map((l) => ({ ...l, systemQty: l.systemQty.toFixed(6), countedQty: l.countedQty.toFixed(6), variance: l.variance.toFixed(6), unitCost: l.unitCost.toFixed(4) })), ...extra });
const actorOf = (req: Actor) => req.user?.sub ?? "admin-key"; // static dev key has no identity: recorded as such

export async function writeAudit(tx: Tx, actor: string, action: string, entityType: string, entityId: string, before: unknown, after: unknown) {
  await tx.auditEvent.create({ data: { id: uuidv7(), actor, action, entityType, entityId, before: (before ?? undefined) as Prisma.InputJsonValue | undefined, after: (after ?? undefined) as Prisma.InputJsonValue | undefined } });
}

@Controller("admin")
@UseGuards(AdminGuard)
export class InventoryController {
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}

  private async scope() {
    const branch = await this.prisma.branch.findFirstOrThrow({ include: { company: true, locations: true } });
    return { tenantId: branch.company.tenantId, companyId: branch.companyId, branchId: branch.id, locationId: branch.locations[0]!.id };
  }

  // ---------- suppliers ----------
  @Post("suppliers")
  async createSupplier(@Req() req: Actor, @Body() b: { name: string; tin?: string }) {
    if (!b?.name?.trim()) throw bad("INVALID_SUPPLIER", "name is required");
    const sc = await this.scope();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const s = await tx.supplier.create({ data: { id: uuidv7(), tenantId: sc.tenantId, companyId: sc.companyId, name: b.name.trim(), tin: b.tin ?? null } });
        await writeAudit(tx, actorOf(req), "supplier.create", "supplier", s.id, null, { name: s.name, tin: s.tin });
        return s;
      });
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw new ConflictException({ code: "SUPPLIER_EXISTS" }); throw e; }
  }
  @Get("suppliers")
  suppliers() { return this.prisma.supplier.findMany({ orderBy: { name: "asc" } }); }

  // ---------- goods receipt ----------
  @Post("goods-receipts")
  async receive(@Req() req: Actor, @Body() b: { supplierId?: string; reference: string; receivedAt?: string; idempotencyKey?: string; lines: Array<{ productId: string; quantity: string; unitCost: string; lotCode?: string; expiryDate?: string }> }) {
    if (!b?.reference?.trim() || !Array.isArray(b.lines) || b.lines.length === 0) throw bad("INVALID_RECEIPT", "reference and at least one line are required");
    for (const l of b.lines) {
      if (!QTY.test(String(l.quantity)) || Number(l.quantity) <= 0) throw bad("INVALID_QUANTITY", `quantity ${l.quantity}`);
      if (!MONEY.test(String(l.unitCost))) throw bad("INVALID_COST", `unitCost ${l.unitCost}`);
      if (l.expiryDate && !/^\d{4}-\d{2}-\d{2}$/.test(l.expiryDate)) throw bad("INVALID_EXPIRY", "expiryDate must be YYYY-MM-DD");
    }
    const sc = await this.scope();
    const key = b.idempotencyKey ?? `grn:${uuidv7()}`;
    const existing = await this.prisma.goodsReceipt.findUnique({ where: { idempotencyKey: key }, include: { lines: true } });
    if (existing) return fmtReceipt(existing, { replay: true });
    if (b.supplierId && !(await this.prisma.supplier.findUnique({ where: { id: b.supplierId } }))) throw new NotFoundException({ code: "SUPPLIER_NOT_FOUND" });
    const at = b.receivedAt ? new Date(b.receivedAt) : new Date();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const products = await tx.product.findMany({ where: { id: { in: b.lines.map((l) => l.productId) } } });
        const byId = new Map(products.map((p) => [p.id, p]));
        const receiptId = uuidv7();
        let total = new Prisma.Decimal(0);
        const lines: Array<{ lineNo: number; productId: string; batchId: string | null; quantity: string; unitCost: string }> = [];
        // Lock in a stable order (same rule as sales) so receipts and sales cannot deadlock.
        const order = b.lines.map((l, i) => ({ l, i })).sort((x, y) => (x.l.productId < y.l.productId ? -1 : x.l.productId > y.l.productId ? 1 : x.i - y.i));
        for (const { l, i } of order) {
          const p = byId.get(l.productId);
          if (!p) throw new NotFoundException({ code: "PRODUCT_NOT_FOUND", detail: l.productId });
          if (!p.isStocked) throw bad("NOT_STOCKED", `${p.sku} is not a stocked product`);
          let batchId: string | null = null;
          if (p.trackExpiry) {
            if (!l.lotCode?.trim() || !l.expiryDate) throw bad("BATCH_REQUIRED", `${p.sku} tracks expiry: lotCode and expiryDate are required`);
            const found = await tx.batch.findUnique({ where: { productId_lotCode: { productId: p.id, lotCode: l.lotCode.trim() } } });
            if (found && found.expiryDate?.toISOString().slice(0, 10) !== l.expiryDate) throw bad("BATCH_EXPIRY_MISMATCH", `lot ${l.lotCode} already exists with another expiry`);
            batchId = found?.id ?? (await tx.batch.create({ data: { id: uuidv7(), tenantId: sc.tenantId, companyId: sc.companyId, productId: p.id, lotCode: l.lotCode.trim(), expiryDate: new Date(l.expiryDate), receivedAt: at, supplierId: b.supplierId ?? null } })).id;
          }
          await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${p.id}))`;
          const bal = await tx.$queryRaw<{ q: Prisma.Decimal }[]>`SELECT COALESCE(SUM(quantity),0) AS q FROM stock_movement WHERE product_id = ${p.id}::uuid AND location_id = ${sc.locationId}::uuid`;
          const current = (await tx.product.findUniqueOrThrow({ where: { id: p.id } })).unitCost; // re-read: an earlier line of this receipt may have changed it
          const newCost = weightedAverageCost({ onHandQty: bal[0]!.q.toFixed(6), currentCost: current.toFixed(4), inQty: l.quantity, inCost: l.unitCost });
          const movementId = uuidv7();
          await tx.stockMovement.create({ data: { id: movementId, tenantId: sc.tenantId, companyId: sc.companyId, branchId: sc.branchId, locationId: sc.locationId, productId: p.id, batchId, quantity: l.quantity, unit: p.unit, unitCost: l.unitCost, movementType: "receipt", sourceType: "goods_receipt", sourceId: receiptId, idempotencyKey: `${key}:${i + 1}`, occurredAt: at } });
          await tx.product.update({ where: { id: p.id }, data: { unitCost: newCost } }); // cost is derived from receipts, never typed in
          total = total.plus(costOf([{ quantity: l.quantity, unitCost: l.unitCost }]));
          lines.push({ lineNo: i + 1, productId: p.id, batchId, quantity: l.quantity, unitCost: l.unitCost });
        }
        const rec = await tx.goodsReceipt.create({
          data: { id: receiptId, tenantId: sc.tenantId, companyId: sc.companyId, branchId: sc.branchId, locationId: sc.locationId, supplierId: b.supplierId ?? null, reference: b.reference.trim(), receivedAt: at, createdBy: actorOf(req), total: total.toFixed(4), idempotencyKey: key,
            lines: { create: lines.sort((x, y) => x.lineNo - y.lineNo).map((l) => ({ id: uuidv7(), ...l })) } },
          include: { lines: true },
        });
        await postJournal(tx, sc, postGoodsReceipt({ value: total.toFixed(4) }), { type: "goods_receipt", id: receiptId }, at);
        await writeAudit(tx, actorOf(req), "goods_receipt.create", "goods_receipt", receiptId, null, { reference: rec.reference, total: rec.total.toFixed(4), lines: lines.length });
        await tx.outboxEvent.create({ data: { id: uuidv7(), aggregate: "stock", eventType: "goods_receipt.posted", payload: { receiptId } } });
        return fmtReceipt(rec);
      });
    } catch (e) {
      if ((e as { code?: string }).code === "P2002" && (e as { meta?: { target?: string[] } }).meta?.target?.some((t) => /idempotency/.test(String(t)))) {
        return fmtReceipt(await this.prisma.goodsReceipt.findUniqueOrThrow({ where: { idempotencyKey: key }, include: { lines: true } }), { replay: true });
      }
      throw e;
    }
  }
  @Get("goods-receipts")
  async receipts() {
    const rows = await this.prisma.goodsReceipt.findMany({ orderBy: { receivedAt: "desc" }, take: 100, include: { lines: true } });
    const sup = new Map((await this.prisma.supplier.findMany()).map((s) => [s.id, s.name]));
    return rows.map((r) => ({ id: r.id, reference: r.reference, supplier: r.supplierId ? sup.get(r.supplierId) ?? null : null, receivedAt: r.receivedAt, total: r.total.toFixed(4), createdBy: r.createdBy, lines: r.lines.length }));
  }

  // ---------- stocktake ----------
  @Post("stocktakes")
  async stocktake(@Req() req: Actor, @Body() b: { note?: string; idempotencyKey?: string; lines: Array<{ productId: string; batchId?: string; counted: string }> }) {
    if (!Array.isArray(b?.lines) || b.lines.length === 0) throw bad("INVALID_STOCKTAKE", "at least one counted line is required");
    const seen = new Set<string>();
    for (const l of b.lines) {
      if (!QTY.test(String(l.counted))) throw bad("INVALID_COUNT", `counted ${l.counted}`);
      const k = `${l.productId}:${l.batchId ?? ""}`;
      if (seen.has(k)) throw bad("DUPLICATE_LINE", `product ${l.productId} counted twice`);
      seen.add(k);
    }
    const sc = await this.scope();
    const key = b.idempotencyKey ?? `st:${uuidv7()}`;
    const dup = await this.prisma.stocktake.findUnique({ where: { idempotencyKey: key }, include: { lines: true } });
    if (dup) return fmtStocktake(dup, { replay: true });
    const at = new Date();
    return this.prisma.$transaction(async (tx) => {
      const id = uuidv7();
      const out: Array<{ productId: string; batchId: string | null; systemQty: string; countedQty: string; variance: string; unitCost: string }> = [];
      let net = new Prisma.Decimal(0);
      const ordered = [...b.lines].sort((x, y) => (x.productId < y.productId ? -1 : x.productId > y.productId ? 1 : 0));
      for (const [i, l] of ordered.entries()) {
        const p = await tx.product.findUnique({ where: { id: l.productId } });
        if (!p) throw new NotFoundException({ code: "PRODUCT_NOT_FOUND", detail: l.productId });
        if (!p.isStocked) throw bad("NOT_STOCKED", `${p.sku} is not a stocked product`);
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${l.productId}))`;
        const bal = l.batchId
          ? await tx.$queryRaw<{ q: Prisma.Decimal }[]>`SELECT COALESCE(SUM(quantity),0) AS q FROM stock_movement WHERE product_id = ${l.productId}::uuid AND location_id = ${sc.locationId}::uuid AND batch_id = ${l.batchId}::uuid`
          : await tx.$queryRaw<{ q: Prisma.Decimal }[]>`SELECT COALESCE(SUM(quantity),0) AS q FROM stock_movement WHERE product_id = ${l.productId}::uuid AND location_id = ${sc.locationId}::uuid`;
        const system = bal[0]!.q;
        const variance = new Prisma.Decimal(l.counted).minus(system);
        const unitCost = p.unitCost.toFixed(4);
        out.push({ productId: l.productId, batchId: l.batchId ?? null, systemQty: system.toFixed(6), countedQty: new Prisma.Decimal(l.counted).toFixed(6), variance: variance.toFixed(6), unitCost });
        if (variance.isZero()) continue;
        const mid = uuidv7();
        await tx.stockMovement.create({ data: { id: mid, tenantId: sc.tenantId, companyId: sc.companyId, branchId: sc.branchId, locationId: sc.locationId, productId: l.productId, batchId: l.batchId ?? null, quantity: variance.toFixed(6), unit: p.unit, unitCost, movementType: "stocktake", sourceType: "stocktake", sourceId: id, idempotencyKey: `${key}:${i + 1}`, occurredAt: at } });
        net = net.plus(costOf([{ quantity: variance.toFixed(6), unitCost }]));
      }
      const st = await tx.stocktake.create({
        data: { id, tenantId: sc.tenantId, companyId: sc.companyId, branchId: sc.branchId, locationId: sc.locationId, note: b.note ?? "", countedAt: at, createdBy: actorOf(req), idempotencyKey: key, lines: { create: out.map((o) => ({ id: uuidv7(), ...o })) } },
        include: { lines: true },
      });
      if (!net.isZero()) await postJournal(tx, sc, postAdjustment({ value: net.toFixed(4) }), { type: "stocktake", id }, at);
      await writeAudit(tx, actorOf(req), "stocktake.create", "stocktake", id, null, { lines: out.length, netValue: net.toFixed(4) });
      return fmtStocktake(st, { netValue: net.toFixed(4) });
    });
  }
  @Get("stocktakes")
  async stocktakes() {
    const rows = await this.prisma.stocktake.findMany({ orderBy: { countedAt: "desc" }, take: 50, include: { lines: true } });
    return rows.map((s) => ({ id: s.id, countedAt: s.countedAt, note: s.note, createdBy: s.createdBy, lines: s.lines.map((l) => ({ productId: l.productId, batchId: l.batchId, systemQty: l.systemQty.toFixed(6), countedQty: l.countedQty.toFixed(6), variance: l.variance.toFixed(6) })) }));
  }

  // ---------- products and prices ----------
  @Get("products")
  async products() {
    const rows = await this.prisma.product.findMany({ include: { barcodes: true }, orderBy: { sku: "asc" } });
    const bal = await this.prisma.$queryRaw<{ product_id: string; quantity: Prisma.Decimal }[]>`SELECT product_id, SUM(quantity) AS quantity FROM stock_balance GROUP BY product_id`;
    const onHand = new Map(bal.map((r) => [r.product_id, r.quantity]));
    return rows.map((p) => ({ id: p.id, sku: p.sku, name: (p.names as Record<string, string>).en ?? p.sku, names: p.names, unit: p.unit, taxCode: p.taxCode, unitPrice: p.unitPrice.toFixed(4), unitCost: p.unitCost.toFixed(4), isStocked: p.isStocked, trackExpiry: p.trackExpiry, onHand: (onHand.get(p.id) ?? new Prisma.Decimal(0)).toFixed(6), barcodes: p.barcodes.map((x) => x.code) }));
  }

  @Post("products")
  async createProduct(@Req() req: Actor, @Body() b: { sku: string; names: Record<string, string>; unit?: string; taxCode: string; unitPrice: string; isStocked?: boolean; trackExpiry?: boolean; barcodes?: string[] }) {
    if (!b?.sku?.trim() || !b.names?.en?.trim() || !MONEY.test(String(b.unitPrice))) throw bad("INVALID_PRODUCT", "sku, names.en and a decimal unitPrice are required");
    const tax = await this.prisma.taxCategory.findUnique({ where: { code: b.taxCode } });
    if (!tax) throw bad("UNKNOWN_TAX_CODE", b.taxCode);
    const sc = await this.scope();
    try {
      return await this.prisma.$transaction(async (tx) => {
        const id = uuidv7();
        const p = await tx.product.create({ data: { id, companyId: sc.companyId, sku: b.sku.trim(), names: b.names, unit: b.unit ?? "pc", taxCode: b.taxCode, unitPrice: b.unitPrice, isStocked: b.isStocked ?? true, trackExpiry: b.trackExpiry ?? false } });
        for (const code of b.barcodes ?? []) await tx.barcode.create({ data: { code, productId: id } });
        await writeAudit(tx, actorOf(req), "product.create", "product", id, null, { sku: p.sku, unitPrice: p.unitPrice.toFixed(4), taxCode: p.taxCode });
        return { id, sku: p.sku };
      });
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw new ConflictException({ code: "SKU_OR_BARCODE_EXISTS" }); throw e; }
  }

  /** Price/name/tax changes bump updatedAt so every till picks them up on its next catalogue sync. Sales already made keep their snapshot. Cost cannot be edited here. */
  @Patch("products/:id")
  async updateProduct(@Req() req: Actor, @Param("id") id: string, @Body() b: { names?: Record<string, string>; unitPrice?: string; taxCode?: string; trackExpiry?: boolean; isStocked?: boolean }) {
    if (b.unitPrice !== undefined && !MONEY.test(String(b.unitPrice))) throw bad("INVALID_PRICE", String(b.unitPrice));
    if (b.taxCode && !(await this.prisma.taxCategory.findUnique({ where: { code: b.taxCode } }))) throw bad("UNKNOWN_TAX_CODE", b.taxCode);
    return this.prisma.$transaction(async (tx) => {
      const before = await tx.product.findUnique({ where: { id } });
      if (!before) throw new NotFoundException({ code: "PRODUCT_NOT_FOUND" });
      const data: Prisma.ProductUpdateInput = { updatedAt: new Date() };
      if (b.names) data.names = { ...(before.names as object), ...b.names };
      if (b.unitPrice !== undefined) data.unitPrice = b.unitPrice;
      if (b.taxCode) data.tax = { connect: { code: b.taxCode } };
      if (typeof b.trackExpiry === "boolean") data.trackExpiry = b.trackExpiry;
      if (typeof b.isStocked === "boolean") data.isStocked = b.isStocked;
      const after = await tx.product.update({ where: { id }, data });
      const pick = (p: typeof before) => ({ names: p.names, unitPrice: p.unitPrice.toFixed(4), taxCode: p.taxCode, trackExpiry: p.trackExpiry, isStocked: p.isStocked });
      await writeAudit(tx, actorOf(req), "product.update", "product", id, pick(before), pick(after));
      return { id, ...pick(after) };
    });
  }

  @Post("products/:id/barcodes")
  async addBarcode(@Req() req: Actor, @Param("id") id: string, @Body() b: { code: string }) {
    if (!/^\d{6,18}$/.test(String(b?.code))) throw bad("INVALID_BARCODE", "digits only, 6 to 18 long");
    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.barcode.create({ data: { code: b.code, productId: id } });
        await tx.product.update({ where: { id }, data: { updatedAt: new Date() } });
        await writeAudit(tx, actorOf(req), "barcode.add", "product", id, null, { code: b.code });
        return { id, code: b.code };
      });
    } catch (e) { if ((e as { code?: string }).code === "P2002") throw new ConflictException({ code: "BARCODE_EXISTS" }); throw e; }
  }

  // ---------- reports ----------
  /** Valuation = sum(quantity x movement unit cost), the same arithmetic the ledger uses, so it must equal account 1300. */
  @Get("stock/valuation")
  async valuation() {
    const rows = await this.prisma.$queryRaw<{ sku: string; name: unknown; quantity: Prisma.Decimal; value: Prisma.Decimal }[]>`
      SELECT p.sku, p.names AS name, v.quantity, v.value FROM reporting.v_inventory_valuation v JOIN product p ON p.id = v.product_id ORDER BY p.sku`;
    const total = rows.reduce((a, r) => a.plus(r.value), new Prisma.Decimal(0));
    const led = await this.prisma.$queryRaw<{ balance: Prisma.Decimal }[]>`SELECT COALESCE(SUM(debit - credit),0) AS balance FROM journal_line WHERE account_code = '1300'`;
    const ledger = led[0]?.balance ?? new Prisma.Decimal(0);
    return { rows: rows.map((r) => ({ sku: r.sku, name: (r.name as Record<string, string>).en ?? r.sku, quantity: r.quantity.toFixed(6), value: r.value.toFixed(4) })), total: total.toFixed(4), ledgerInventory: ledger.toFixed(4), matchesLedger: total.minus(ledger).abs().lt(0.01) };
  }

  @Get("stock/expiry")
  async expiry(@Query("days") days = "30") {
    const n = Math.max(0, Math.min(3650, Number(days) || 30));
    const rows = await this.prisma.$queryRaw<{ sku: string; lot_code: string; expiry_date: Date; quantity: Prisma.Decimal; days_left: number }[]>`
      SELECT p.sku, b.lot_code, b.expiry_date, b.quantity, (b.expiry_date - CURRENT_DATE)::int AS days_left
      FROM reporting.v_batch_balance b JOIN product p ON p.id = b.product_id
      WHERE b.quantity > 0 AND b.expiry_date IS NOT NULL AND b.expiry_date <= CURRENT_DATE + ${n}::int
      ORDER BY b.expiry_date, p.sku`;
    return rows.map((r) => ({ sku: r.sku, lotCode: r.lot_code, expiryDate: r.expiry_date.toISOString().slice(0, 10), quantity: r.quantity.toFixed(6), daysLeft: r.days_left, expired: r.days_left < 0 }));
  }

  @Get("audit")
  async audit(@Query("entityType") entityType?: string, @Query("limit") limit = "100") {
    return this.prisma.auditEvent.findMany({ where: entityType ? { entityType } : {}, orderBy: { at: "desc" }, take: Math.min(500, Number(limit) || 100) });
  }
}
