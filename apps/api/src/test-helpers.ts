import "reflect-metadata";
import { Test } from "@nestjs/testing";
import type { INestApplication } from "@nestjs/common";
import request from "supertest";
import { PrismaClient } from "@prisma/client";
import { RWF, idempotencyKey, priceRefund, priceSale, settleCash, uuidv7, dec } from "@mercanta/domain";
import type { TillEvent } from "@mercanta/contracts";
import { AppModule } from "./app.module.js";
import { DEV_TILL_TOKENS, IDS, seedDemo } from "./seed.js";

export interface Booted { app: INestApplication; prisma: PrismaClient; close: () => Promise<void> }
export const admin = { "x-api-key": "dev-admin-key" };
export const bearer = (till: string) => ({ authorization: `Bearer ${DEV_TILL_TOKENS[till]}` });
export { IDS };

export async function boot(listen = false): Promise<Booted & { url?: string }> {
  const prisma = new PrismaClient();
  const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = mod.createNestApplication();
  app.setGlobalPrefix("api/v1");
  await app.init();
  let url: string | undefined;
  if (listen) { await app.listen(0, "127.0.0.1"); url = `${await app.getUrl()}/api/v1`; }
  return { app, prisma, url, close: async () => { await app.close(); await prisma.$disconnect(); } };
}

export async function resetDb(prisma: PrismaClient) {
  await prisma.$executeRawUnsafe(`TRUNCATE payment_event, payment_intent, audit_event, stocktake_line, stocktake, goods_receipt_line, goods_receipt, batch, supplier, till_cash_movement, till_session_close, till_session, cashier, fiscal_document, journal_line, journal_entry, sale_refund_line, sale_refund, stock_reservation, sale, sale_line, sale_payment, stock_movement, outbox_event, sync_conflict, barcode, product, till, tax_category, location, branch, company, tenant CASCADE`);
  await seedDemo(prisma);
}

export type CatItem = { productId: string; sku: string; name: string; unit: string; taxCode: string; taxRate: string; unitPrice: string };
export async function catalogue(app: INestApplication, till = IDS.till1): Promise<CatItem[]> {
  const r = await request(app.getHttpServer()).get(`/api/v1/sync/terminals/${till}/catalogue`).set(bearer(till)).expect(200);
  return r.body.products;
}

export function saleEvent(tillId: string, seq: number, item: CatItem, qty: string): TillEvent {
  const priced = priceSale([{ item, quantity: qty }], RWF);
  const pay = settleCash(priced.total, "1000000", RWF);
  return { eventType: "sale.completed", eventId: uuidv7(), idempotencyKey: idempotencyKey(tillId, seq), seq, occurredAt: new Date().toISOString(), payload: { saleId: uuidv7(), tillId, cashierId: "c1", receiptNo: `T-${seq}`, ...priced, payments: [pay] } };
}

export function refundEvent(tillId: string, seq: number, sale: Extract<TillEvent, { eventType: "sale.completed" }>, lines: Array<{ lineNo: number; quantity: string }>, already = new Map<number, { quantity: string; amount: string }>()): TillEvent {
  const done = new Map([...already].map(([k, v]) => [k, { quantity: dec(v.quantity), amount: dec(v.amount) }]));
  const priced = priceRefund(sale.payload.lines, done, lines, RWF);
  return {
    eventType: "sale.refunded", eventId: uuidv7(), idempotencyKey: idempotencyKey(tillId, seq), seq, occurredAt: new Date().toISOString(),
    payload: { refundId: uuidv7(), originalSaleId: sale.payload.saleId, originalReceiptNo: sale.payload.receiptNo, tillId, cashierId: "c1", receiptNo: `R-${seq}`, ...priced, payments: [{ method: "cash", amount: priced.total }] },
  } as TillEvent;
}

export const post = (app: INestApplication, till: string, events: TillEvent[]) =>
  request(app.getHttpServer()).post(`/api/v1/sync/terminals/${till}/events`).set(bearer(till)).send({ events });
export const reserve = (app: INestApplication, till: string, saleId: string, lines: Array<{ productId: string; quantity: string }>) =>
  request(app.getHttpServer()).post(`/api/v1/sync/terminals/${till}/reservations`).set(bearer(till)).send({ saleId, lines });
