import "reflect-metadata";
import { PrismaClient } from "@prisma/client";
import { costOf, dec, postOpening } from "@mercanta/domain";
import { hashPin } from "@mercanta/auth";
import { hashToken } from "./auth.js";
import { postJournal } from "./finance/posting.js";

export const IDS = {
  tenant: "01900000-0000-7000-8000-000000000001",
  company: "01900000-0000-7000-8000-000000000002",
  branch: "01900000-0000-7000-8000-000000000003",
  shop: "01900000-0000-7000-8000-000000000004",
  till1: "01900000-0000-7000-8000-0000000000a1",
  till2: "01900000-0000-7000-8000-0000000000a2",
  alice: "01900000-0000-7000-8000-0000000000c1",
  sam: "01900000-0000-7000-8000-0000000000c2",
  mary: "01900000-0000-7000-8000-0000000000c3",
};
/** Demo credentials. PINs are published here on purpose: this is seed data for demos and tests, never for production. */
export const DEMO_CASHIERS = [
  { id: IDS.alice, name: "Alice (cashier)", role: "cashier", pin: "1111" },
  { id: IDS.sam, name: "Sam (supervisor)", role: "supervisor", pin: "2222" },
  { id: IDS.mary, name: "Mary (manager)", role: "manager", pin: "3333" },
] as const;
export const DEV_TILL_TOKENS: Record<string, string> = { [IDS.till1]: "dev-till-token-1", [IDS.till2]: "dev-till-token-2" };

function ean13(body12: string): string {
  const s = [...body12].reduce((a, d, i) => a + Number(d) * (i % 2 === 0 ? 1 : 3), 0);
  return body12 + String((10 - (s % 10)) % 10);
}

interface Demo { sku: string; en: string; rw: string; fr: string; unit: string; tax: "A" | "B"; price: string; stock: string }
// Generic product names only (no real trademarks). Full ~500 product seed arrives in Slice 8.
export const DEMO_PRODUCTS: Demo[] = [
  { sku: "RICE-5KG", en: "Rice 5kg", rw: "Umuceri 5kg", fr: "Riz 5kg", unit: "pc", tax: "A", price: "6500", stock: "120" },
  { sku: "BEANS-1KG", en: "Beans 1kg", rw: "Ibishyimbo 1kg", fr: "Haricots 1kg", unit: "pc", tax: "A", price: "1400", stock: "200" },
  { sku: "MAIZE-FLOUR-1KG", en: "Maize flour 1kg", rw: "Ifu y'ibigori 1kg", fr: "Farine de maïs 1kg", unit: "pc", tax: "A", price: "1300", stock: "150" },
  { sku: "SUGAR-1KG", en: "Sugar 1kg", rw: "Isukari 1kg", fr: "Sucre 1kg", unit: "pc", tax: "B", price: "1800", stock: "180" },
  { sku: "OIL-1L", en: "Cooking oil 1L", rw: "Amavuta yo guteka 1L", fr: "Huile de cuisine 1L", unit: "pc", tax: "B", price: "3200", stock: "90" },
  { sku: "SALT-500G", en: "Salt 500g", rw: "Umunyu 500g", fr: "Sel 500g", unit: "pc", tax: "B", price: "500", stock: "300" },
  { sku: "SODA-500ML", en: "Soda 500ml", rw: "Soda 500ml", fr: "Soda 500ml", unit: "pc", tax: "B", price: "600", stock: "400" },
  { sku: "WATER-1500ML", en: "Bottled water 1.5L", rw: "Amazi 1.5L", fr: "Eau 1,5L", unit: "pc", tax: "B", price: "900", stock: "350" },
  { sku: "JUICE-1L", en: "Fruit juice 1L", rw: "Umutobe 1L", fr: "Jus de fruit 1L", unit: "pc", tax: "B", price: "2200", stock: "80" },
  { sku: "MILK-1L", en: "Fresh milk 1L", rw: "Amata 1L", fr: "Lait frais 1L", unit: "pc", tax: "A", price: "1100", stock: "100" },
  { sku: "EGGS-TRAY", en: "Eggs tray (30)", rw: "Amagi (30)", fr: "Œufs plateau (30)", unit: "pc", tax: "A", price: "5500", stock: "40" },
  { sku: "BREAD-LOAF", en: "Bread loaf", rw: "Umugati", fr: "Pain", unit: "pc", tax: "A", price: "1000", stock: "60" },
  { sku: "TOMATO-KG", en: "Tomatoes (per kg)", rw: "Inyanya (kg)", fr: "Tomates (kg)", unit: "kg", tax: "A", price: "1200", stock: "50.000" },
  { sku: "ONION-KG", en: "Onions (per kg)", rw: "Ibitunguru (kg)", fr: "Oignons (kg)", unit: "kg", tax: "A", price: "1000", stock: "60.000" },
  { sku: "BEEF-KG", en: "Beef (per kg)", rw: "Inyama y'inka (kg)", fr: "Bœuf (kg)", unit: "kg", tax: "A", price: "5500", stock: "30.000" },
  { sku: "SOAP-BAR", en: "Laundry soap bar", rw: "Isabune", fr: "Savon de ménage", unit: "pc", tax: "B", price: "700", stock: "250" },
  { sku: "TOOTHPASTE-100ML", en: "Toothpaste 100ml", rw: "Umuti w'amenyo 100ml", fr: "Dentifrice 100ml", unit: "pc", tax: "B", price: "1500", stock: "70" },
  { sku: "LAST-ONE", en: "Demo item (1 left)", rw: "Igicuruzwa cy'ikizamini", fr: "Article de démo (1 restant)", unit: "pc", tax: "B", price: "1000", stock: "1" },
];

export async function seedDemo(prisma: PrismaClient): Promise<void> {
  await prisma.tenant.upsert({ where: { id: IDS.tenant }, update: {}, create: { id: IDS.tenant, name: "Demo Supermarket Ltd" } });
  await prisma.company.upsert({ where: { id: IDS.company }, update: {}, create: { id: IDS.company, tenantId: IDS.tenant, name: "Demo Supermarket", currency: "RWF" } });
  await prisma.branch.upsert({ where: { id: IDS.branch }, update: {}, create: { id: IDS.branch, companyId: IDS.company, name: "Kigali Main" } });
  await prisma.location.upsert({ where: { id: IDS.shop }, update: {}, create: { id: IDS.shop, branchId: IDS.branch, name: "Shop floor", type: "shop" } });
  for (const [id, name] of [[IDS.till1, "Till 1"], [IDS.till2, "Till 2"]] as const) {
    const hash = hashToken(DEV_TILL_TOKENS[id]!);
    await prisma.till.upsert({
      where: { id }, update: { deviceTokenHash: hash },
      create: { id, tenantId: IDS.tenant, companyId: IDS.company, branchId: IDS.branch, locationId: IDS.shop, name, deviceTokenHash: hash },
    });
  }
  for (const c of DEMO_CASHIERS) {
    await prisma.cashier.upsert({ where: { id: c.id }, update: {}, create: { id: c.id, tenantId: IDS.tenant, companyId: IDS.company, branchId: IDS.branch, name: c.name, role: c.role, pinHash: { ...hashPin(c.pin) } } });
  }
  await prisma.taxCategory.upsert({ where: { code: "A" }, update: {}, create: { code: "A", rate: "0.00", rraCode: "A" } });
  await prisma.taxCategory.upsert({ where: { code: "B" }, update: {}, create: { code: "B", rate: "18.00", rraCode: "B" } });
  let n = 0x100;
  for (const p of DEMO_PRODUCTS) {
    n += 1;
    const id = `01900000-0000-7000-8000-${n.toString(16).padStart(12, "0")}`;
    await prisma.product.upsert({
      where: { companyId_sku: { companyId: IDS.company, sku: p.sku } },
      update: {},
      create: { id, companyId: IDS.company, sku: p.sku, names: { en: p.en, rw: p.rw, fr: p.fr }, unit: p.unit, taxCode: p.tax, unitPrice: p.price, unitCost: dec(p.price).mul("0.7").toFixed(4) },
    });
    const prod = await prisma.product.findUniqueOrThrow({ where: { companyId_sku: { companyId: IDS.company, sku: p.sku } } });
    // Demo barcodes use the GS1 restricted-circulation prefix 299 so they never collide with real products.
    const code = ean13("299" + String(n).padStart(9, "0"));
    await prisma.barcode.upsert({ where: { code }, update: {}, create: { code, productId: prod.id } });
    const key = `opening:${p.sku}`;
    if (!(await prisma.stockMovement.findUnique({ where: { idempotencyKey: key } }))) {
      await prisma.stockMovement.create({
        data: {
          id: `01900000-0000-7000-9000-${n.toString(16).padStart(12, "0")}`, tenantId: IDS.tenant, companyId: IDS.company, branchId: IDS.branch, locationId: IDS.shop,
          productId: prod.id, quantity: p.stock, unit: p.unit, unitCost: prod.unitCost.toFixed(4), movementType: "opening", sourceType: "opening", sourceId: prod.id, idempotencyKey: key, occurredAt: new Date("2026-12-01T06:00:00Z"),
        },
      });
      await postJournal(prisma, { tenantId: IDS.tenant, companyId: IDS.company, branchId: IDS.branch }, postOpening({ value: costOf([{ quantity: p.stock, unitCost: prod.unitCost.toFixed(4) }]) }), { type: "opening", id: prod.id }, new Date("2026-12-01T06:00:00Z"));
    }
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  const prisma = new PrismaClient();
  seedDemo(prisma).then(() => prisma.$disconnect()).then(() => console.log("seeded demo data")).catch((e) => { console.error(e); process.exit(1); });
}
