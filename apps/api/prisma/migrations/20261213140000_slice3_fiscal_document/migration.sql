-- CreateTable
CREATE TABLE "fiscal_document" (
    "id" UUID NOT NULL,
    "seq_no" BIGSERIAL NOT NULL,
    "tenant_id" UUID NOT NULL,
    "company_id" UUID NOT NULL,
    "branch_id" UUID NOT NULL,
    "till_id" UUID NOT NULL,
    "terminal_seq" BIGINT NOT NULL,
    "source_type" TEXT NOT NULL,
    "source_id" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "provider_id" TEXT NOT NULL,
    "fiscal_receipt_no" INTEGER NOT NULL,
    "receipt_counter" TEXT NOT NULL,
    "sdc_id" TEXT NOT NULL,
    "sdc_date_time" TIMESTAMPTZ NOT NULL,
    "internal_data" TEXT NOT NULL,
    "signature" TEXT NOT NULL,
    "qr_payload" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "fiscal_document_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_document_seq_no_key" ON "fiscal_document"("seq_no");

-- CreateIndex
CREATE INDEX "fiscal_document_till_id_seq_no_idx" ON "fiscal_document"("till_id", "seq_no");

-- CreateIndex
CREATE UNIQUE INDEX "fiscal_document_source_type_source_id_key" ON "fiscal_document"("source_type", "source_id");

-- Fiscal documents are evidence of what the provider acknowledged: never edited or deleted.
CREATE TRIGGER fiscal_document_append_only BEFORE UPDATE OR DELETE ON "fiscal_document" FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
