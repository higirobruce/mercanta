-- AlterTable
ALTER TABLE "product" ADD COLUMN     "unit_cost" DECIMAL(18,4) NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "stock_movement" ADD COLUMN     "unit_cost" DECIMAL(18,4) NOT NULL DEFAULT 0;

-- CreateTable
CREATE TABLE "account" (
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "type" TEXT NOT NULL,

    CONSTRAINT "account_pkey" PRIMARY KEY ("code")
);

-- CreateTable
CREATE TABLE "journal_entry" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "posting_type" TEXT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "posted_at" TIMESTAMPTZ NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "journal_entry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "journal_line" (
    "id" UUID NOT NULL,
    "entry_id" UUID NOT NULL,
    "line_no" INTEGER NOT NULL,
    "account_code" TEXT NOT NULL,
    "debit" DECIMAL(18,4) NOT NULL,
    "credit" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "journal_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_refund" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "till_id" UUID NOT NULL,
    "terminal_seq" BIGINT NOT NULL,
    "idempotency_key" TEXT NOT NULL,
    "original_sale_id" UUID NOT NULL,
    "receipt_no" TEXT NOT NULL,
    "cashier_id" TEXT NOT NULL,
    "occurred_at" TIMESTAMPTZ NOT NULL,
    "received_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "currency" TEXT NOT NULL,
    "subtotal" DECIMAL(18,4) NOT NULL,
    "tax_total" DECIMAL(18,4) NOT NULL,
    "total" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "sale_refund_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "sale_refund_line" (
    "id" UUID NOT NULL,
    "refund_id" UUID NOT NULL,
    "sale_line_no" INTEGER NOT NULL,
    "sale_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" DECIMAL(18,6) NOT NULL,
    "line_total" DECIMAL(18,4) NOT NULL,

    CONSTRAINT "sale_refund_line_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "stock_reservation" (
    "id" UUID NOT NULL,
    "till_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "sale_id" UUID NOT NULL,
    "product_id" UUID NOT NULL,
    "quantity" DECIMAL(18,6) NOT NULL,
    "expires_at" TIMESTAMPTZ NOT NULL,
    "consumed_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "stock_reservation_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "journal_entry_source_type_source_id_posting_type_key" ON "journal_entry"("source_type", "source_id", "posting_type");

-- CreateIndex
CREATE UNIQUE INDEX "journal_line_entry_id_line_no_key" ON "journal_line"("entry_id", "line_no");

-- CreateIndex
CREATE UNIQUE INDEX "sale_refund_idempotency_key_key" ON "sale_refund"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "sale_refund_till_id_terminal_seq_key" ON "sale_refund"("till_id", "terminal_seq");

-- CreateIndex
CREATE INDEX "stock_reservation_product_id_location_id_idx" ON "stock_reservation"("product_id", "location_id");

-- CreateIndex
CREATE UNIQUE INDEX "stock_reservation_sale_id_product_id_key" ON "stock_reservation"("sale_id", "product_id");

-- AddForeignKey
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_entry_id_fkey" FOREIGN KEY ("entry_id") REFERENCES "journal_entry"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "journal_line" ADD CONSTRAINT "journal_line_account_code_fkey" FOREIGN KEY ("account_code") REFERENCES "account"("code") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_refund" ADD CONSTRAINT "sale_refund_original_sale_id_fkey" FOREIGN KEY ("original_sale_id") REFERENCES "sale"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "sale_refund_line" ADD CONSTRAINT "sale_refund_line_refund_id_fkey" FOREIGN KEY ("refund_id") REFERENCES "sale_refund"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- ===== Hand-written guards (docs/02-schema-spec.md §3) =====

-- Journal and refunds are append-only.
CREATE TRIGGER journal_entry_append_only BEFORE UPDATE OR DELETE ON "journal_entry" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER journal_line_append_only BEFORE UPDATE OR DELETE ON "journal_line" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER sale_refund_append_only BEFORE UPDATE OR DELETE ON "sale_refund" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER sale_refund_line_append_only BEFORE UPDATE OR DELETE ON "sale_refund_line" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();

-- A journal line has exactly one positive side.
ALTER TABLE "journal_line" ADD CONSTRAINT journal_line_one_side CHECK (debit >= 0 AND credit >= 0 AND ((debit > 0 AND credit = 0) OR (credit > 0 AND debit = 0)));

-- Every journal entry must balance at commit (deferred so all lines can be inserted first).
CREATE OR REPLACE FUNCTION mercanta_check_journal_balance() RETURNS trigger AS $$
DECLARE d numeric; c numeric; n integer;
BEGIN
  SELECT COALESCE(SUM(debit),0), COALESCE(SUM(credit),0), COUNT(*) INTO d, c, n FROM "journal_line" WHERE entry_id = NEW.entry_id;
  IF d <> c THEN
    RAISE EXCEPTION 'journal entry % is unbalanced: debit % <> credit %', NEW.entry_id, d, c USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF n < 2 THEN
    RAISE EXCEPTION 'journal entry % needs at least two lines', NEW.entry_id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER journal_line_balance AFTER INSERT ON "journal_line" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION mercanta_check_journal_balance();

-- An entry without lines must not survive the transaction either.
CREATE OR REPLACE FUNCTION mercanta_check_entry_has_lines() RETURNS trigger AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM "journal_line" WHERE entry_id = NEW.id) THEN
    RAISE EXCEPTION 'journal entry % has no lines', NEW.id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
CREATE CONSTRAINT TRIGGER journal_entry_has_lines AFTER INSERT ON "journal_entry" DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION mercanta_check_entry_has_lines();

-- Refunds can never exceed what was sold, per line, even under concurrency (the sale_line row is locked).
CREATE OR REPLACE FUNCTION mercanta_check_refund_quantity() RETURNS trigger AS $$
DECLARE sold numeric; sold_amt numeric; refunded numeric; refunded_amt numeric;
BEGIN
  SELECT quantity, line_total INTO sold, sold_amt FROM "sale_line" WHERE sale_id = NEW.sale_id AND line_no = NEW.sale_line_no FOR UPDATE;
  IF sold IS NULL THEN
    RAISE EXCEPTION 'refund references unknown sale line % of sale %', NEW.sale_line_no, NEW.sale_id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  SELECT COALESCE(SUM(quantity),0), COALESCE(SUM(line_total),0) INTO refunded, refunded_amt FROM "sale_refund_line" WHERE sale_id = NEW.sale_id AND sale_line_no = NEW.sale_line_no AND id <> NEW.id;
  IF refunded + NEW.quantity > sold OR refunded_amt + NEW.line_total > sold_amt THEN
    RAISE EXCEPTION 'refund exceeds sold quantity or amount for line % of sale %', NEW.sale_line_no, NEW.sale_id USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER sale_refund_line_not_over_sold BEFORE INSERT ON "sale_refund_line" FOR EACH ROW EXECUTE FUNCTION mercanta_check_refund_quantity();

-- Reporting: trial balance (read-only view, ADR 005).
CREATE VIEW reporting.v_trial_balance AS
  SELECT a.code, a.name, a.type, COALESCE(SUM(l.debit),0) AS debit, COALESCE(SUM(l.credit),0) AS credit, COALESCE(SUM(l.debit - l.credit),0) AS balance
  FROM "account" a LEFT JOIN "journal_line" l ON l.account_code = a.code GROUP BY a.code, a.name, a.type;

-- Seed the default chart of accounts (codes referenced by packages/domain ACCOUNTS).
INSERT INTO "account"(code, name, type) VALUES
  ('1010', 'Cash on hand', 'asset'),
  ('1300', 'Inventory', 'asset'),
  ('2100', 'VAT payable', 'liability'),
  ('3000', 'Opening balance equity', 'equity'),
  ('4000', 'Sales revenue', 'revenue'),
  ('5000', 'Cost of goods sold', 'expense'),
  ('5100', 'Inventory adjustments', 'expense');
