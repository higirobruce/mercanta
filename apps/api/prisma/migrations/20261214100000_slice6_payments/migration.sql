-- AlterTable
ALTER TABLE "sale_payment" ADD COLUMN     "intent_id" UUID,
ADD COLUMN     "reference" TEXT;

-- CreateTable
CREATE TABLE "payment_intent" (
    "id" UUID NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "till_id" UUID NOT NULL,
    "method" TEXT NOT NULL,
    "amount" DECIMAL(18,4) NOT NULL,
    "currency" TEXT NOT NULL,
    "msisdn" TEXT,
    "status" TEXT NOT NULL,
    "provider_ref" TEXT,
    "reason" TEXT,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expires_at" TIMESTAMPTZ NOT NULL,

    CONSTRAINT "payment_intent_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "payment_event" (
    "id" UUID NOT NULL,
    "intent_id" UUID NOT NULL,
    "at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "from_status" TEXT,
    "to_status" TEXT NOT NULL,
    "detail" JSONB,

    CONSTRAINT "payment_event_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "payment_intent_status_idx" ON "payment_intent"("status");

-- CreateIndex
CREATE UNIQUE INDEX "payment_intent_method_provider_ref_key" ON "payment_intent"("method", "provider_ref");

-- CreateIndex
CREATE INDEX "payment_event_intent_id_idx" ON "payment_event"("intent_id");

-- CreateIndex
CREATE UNIQUE INDEX "sale_payment_intent_id_key" ON "sale_payment"("intent_id");


-- Payment intent state machine, enforced in the database so no code path can capture twice or revive a terminal intent.
CREATE FUNCTION mercanta_payment_intent_guard() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN RAISE EXCEPTION 'payment_intent rows are never deleted'; END IF;
  IF NEW.id <> OLD.id OR NEW.method <> OLD.method OR NEW.amount <> OLD.amount OR NEW.currency <> OLD.currency OR NEW.till_id <> OLD.till_id THEN
    RAISE EXCEPTION 'payment_intent identity, method, amount and till are immutable';
  END IF;
  IF OLD.provider_ref IS NOT NULL AND NEW.provider_ref IS DISTINCT FROM OLD.provider_ref THEN
    RAISE EXCEPTION 'payment_intent provider reference is immutable once set';
  END IF;
  IF NEW.status = OLD.status THEN
    IF OLD.status IN ('captured','failed','cancelled') THEN RAISE EXCEPTION 'payment_intent % is terminal', OLD.status; END IF;
    RETURN NEW;
  END IF;
  IF NOT (
    (OLD.status = 'initiated' AND NEW.status IN ('pending','failed','cancelled','pending_reconcile')) OR
    (OLD.status = 'pending' AND NEW.status IN ('captured','failed','cancelled','pending_reconcile')) OR
    (OLD.status = 'pending_reconcile' AND NEW.status IN ('captured','failed','cancelled'))
  ) THEN
    RAISE EXCEPTION 'illegal payment_intent transition % -> %', OLD.status, NEW.status;
  END IF;
  RETURN NEW;
END $$ LANGUAGE plpgsql;
CREATE TRIGGER payment_intent_guard BEFORE UPDATE OR DELETE ON "payment_intent" FOR EACH ROW EXECUTE FUNCTION mercanta_payment_intent_guard();
CREATE TRIGGER payment_event_append_only BEFORE UPDATE OR DELETE ON "payment_event" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();

INSERT INTO "account"(code, name, type) VALUES
  ('1020', 'Mobile money clearing', 'asset'),
  ('1030', 'Card clearing', 'asset')
ON CONFLICT (code) DO NOTHING;
