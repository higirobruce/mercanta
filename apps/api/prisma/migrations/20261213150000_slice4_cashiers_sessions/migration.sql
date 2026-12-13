-- AlterTable
ALTER TABLE "sale" ADD COLUMN     "bundle_version" TEXT,
ADD COLUMN     "session_id" UUID;

-- AlterTable
ALTER TABLE "sale_refund" ADD COLUMN     "approved_by" TEXT,
ADD COLUMN     "bundle_version" TEXT,
ADD COLUMN     "session_id" UUID;

-- CreateTable
CREATE TABLE "cashier" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "pin_hash" JSONB NOT NULL,
    "active" BOOLEAN NOT NULL DEFAULT true,
    "version" INTEGER NOT NULL DEFAULT 1,
    "revoked_at" TIMESTAMPTZ,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "cashier_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "till_session" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "location_id" UUID NOT NULL,
    "till_id" UUID NOT NULL,
    "cashier_id" TEXT NOT NULL,
    "opened_at" TIMESTAMPTZ NOT NULL,
    "opening_float" DECIMAL(18,4) NOT NULL,
    "bundle_version" TEXT,
    "idempotency_key" TEXT NOT NULL,

    CONSTRAINT "till_session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "till_session_close" (
    "session_id" UUID NOT NULL,
    "closed_at" TIMESTAMPTZ NOT NULL,
    "cashier_id" TEXT NOT NULL,
    "counted" DECIMAL(18,4) NOT NULL,
    "expected_claimed" DECIMAL(18,4) NOT NULL,
    "expected" DECIMAL(18,4) NOT NULL,
    "variance" DECIMAL(18,4) NOT NULL,
    "idempotency_key" TEXT NOT NULL,

    CONSTRAINT "till_session_close_pkey" PRIMARY KEY ("session_id")
);

-- CreateTable
CREATE TABLE "till_cash_movement" (
    "id" UUID NOT NULL,
    "session_id" UUID NOT NULL,
    "till_id" UUID NOT NULL,
    "cashier_id" TEXT NOT NULL,
    "direction" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "reason" TEXT NOT NULL,
    "approved_by" TEXT,
    "occurred_at" TIMESTAMPTZ NOT NULL,
    "idempotency_key" TEXT NOT NULL,

    CONSTRAINT "till_cash_movement_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "till_session_idempotency_key_key" ON "till_session"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "till_session_close_idempotency_key_key" ON "till_session_close"("idempotency_key");

-- CreateIndex
CREATE UNIQUE INDEX "till_cash_movement_idempotency_key_key" ON "till_cash_movement"("idempotency_key");

-- CreateIndex
CREATE INDEX "till_cash_movement_session_id_idx" ON "till_cash_movement"("session_id");

-- AddForeignKey
ALTER TABLE "till_session_close" ADD CONSTRAINT "till_session_close_session_id_fkey" FOREIGN KEY ("session_id") REFERENCES "till_session"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Session facts are immutable evidence; only cashiers (credentials) are mutable.
CREATE TRIGGER till_session_append_only BEFORE UPDATE OR DELETE ON "till_session" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER till_session_close_append_only BEFORE UPDATE OR DELETE ON "till_session_close" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER till_cash_movement_append_only BEFORE UPDATE OR DELETE ON "till_cash_movement" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();

-- Till cash over/short (variance posting target).
INSERT INTO "account"(code, name, type) VALUES ('5200', 'Cash over/short', 'expense') ON CONFLICT (code) DO NOTHING;
