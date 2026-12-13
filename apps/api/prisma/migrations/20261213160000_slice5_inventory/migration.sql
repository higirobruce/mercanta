-- AlterTable
ALTER TABLE "product" ADD COLUMN     "track_expiry" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "stock_movement" ADD COLUMN     "batch_id" UUID;

-- CreateTable
CREATE TABLE "supplier" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "tin" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "supplier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "batch" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "lot_code" TEXT NOT NULL,
    "expiry_date" DATE,
    "received_at" TIMESTAMPTZ NOT NULL,
    "supplier_id" UUID,

    CONSTRAINT "batch_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipt" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "supplier_id" UUID,
    "reference" TEXT NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL,
    "created_by" TEXT NOT NULL,
    "total" DECIMAL(18,4) NOT NULL,
    "idempotency_key" TEXT NOT NULL,

    CONSTRAINT "goods_receipt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "goods_receipt_line" (
    "id" UUID NOT NULL,
    "receipt_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "product_id" UUID NOT NULL,
    "batch_id" UUID,
    "quantity" DECIMAL(18,6) NOT NULL,
    "unit_cost" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "goods_receipt_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stocktake" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "note" TEXT NOT NULL,
    "counted_at" TIMESTAMPTZ NOT NULL,
    "created_by" TEXT NOT NULL,
    "idempotency_key" TEXT NOT NULL,

    CONSTRAINT "stocktake_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stocktake_line" (
    "id" UUID NOT NULL,
    "stocktake_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "batch_id" UUID,
    "system_qty" DECIMAL(18,6) NOT NULL,
    "counted_qty" DECIMAL(18,6) NOT NULL,
    "variance" DECIMAL(18,6) NOT NULL,
    "unit_cost" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "stocktake_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_event" (
    "id" UUID NOT NULL,
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,

    CONSTRAINT "audit_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "supplier_company_id_name_key" ON "supplier"("company_id", "name");

-- CreateIndex
CREATE UNIQUE INDEX "batch_product_id_lot_code_key" ON "batch"("product_id", "lot_code");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipt_idempotency_key_key" ON "goods_receipt"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "goods_receipt_line_receipt_id_line_no_key" ON "goods_receipt_line"("receipt_id", "line_no");

-- CreateIndex
CREATE UNIQUE INDEX "stocktake_idempotency_key_key" ON "stocktake"("idempotency_key");

-- CreateIndex
CREATE INDEX "audit_event_entity_type_entity_id_idx" ON "audit_event"("entity_type", "entity_id");

-- AddForeignKey
ALTER TABLE "goods_receipt_line" ADD CONSTRAINT "goods_receipt_line_receipt_id_fkey" FOREIGN KEY ("receipt_id") REFERENCES "goods_receipt"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "stocktake_line" ADD CONSTRAINT "stocktake_line_stocktake_id_fkey" FOREIGN KEY ("stocktake_id") REFERENCES "stocktake"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TRIGGER batch_append_only BEFORE UPDATE OR DELETE ON "batch" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER goods_receipt_append_only BEFORE UPDATE OR DELETE ON "goods_receipt" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER goods_receipt_line_append_only BEFORE UPDATE OR DELETE ON "goods_receipt_line" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER stocktake_append_only BEFORE UPDATE OR DELETE ON "stocktake" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER stocktake_line_append_only BEFORE UPDATE OR DELETE ON "stocktake_line" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER audit_event_append_only BEFORE UPDATE OR DELETE ON "audit_event" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();

-- Goods received not invoiced (goods receipt posting target until supplier invoices exist).
INSERT INTO "account"(code, name, type) VALUES ('2000', 'Goods received not invoiced', 'liability') ON CONFLICT (code) DO NOTHING;

-- Inventory valued exactly as the ledger values it: sum(quantity x movement unit cost). Equals account 1300 by construction.
CREATE VIEW reporting.v_inventory_valuation AS
  SELECT product_id, location_id, SUM(quantity) AS quantity, SUM(quantity * unit_cost) AS value
  FROM "stock_movement" GROUP BY product_id, location_id;

-- Per-batch balances (batch-tracked products).
CREATE VIEW reporting.v_batch_balance AS
  SELECT m.batch_id, m.product_id, m.location_id, b.lot_code, b.expiry_date, SUM(m.quantity) AS quantity
  FROM "stock_movement" m JOIN "batch" b ON b.id = m.batch_id
  GROUP BY m.batch_id, m.product_id, m.location_id, b.lot_code, b.expiry_date;
