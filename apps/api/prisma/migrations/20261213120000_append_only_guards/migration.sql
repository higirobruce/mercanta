-- Append-only guards (docs/02-schema-spec.md §3). Corrections are new rows (reversals), never updates.
CREATE OR REPLACE FUNCTION mercanta_forbid_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'table % is append-only (% is not allowed)', TG_TABLE_NAME, TG_OP USING ERRCODE = 'integrity_constraint_violation';
END;
$$ LANGUAGE plpgsql;

CREATE TRIGGER stock_movement_append_only BEFORE UPDATE OR DELETE ON "stock_movement"
  FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER sale_append_only BEFORE UPDATE OR DELETE ON "sale"
  FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER sale_line_append_only BEFORE UPDATE OR DELETE ON "sale_line"
  FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();
CREATE TRIGGER sale_payment_append_only BEFORE UPDATE OR DELETE ON "sale_payment"
  FOR EACH ROW EXECUTE FUNCTION mercanta_forbid_mutation();

-- Derived stock balance (never stored as truth).
CREATE VIEW "stock_balance" AS
  SELECT product_id, location_id, SUM(quantity) AS quantity
  FROM "stock_movement" GROUP BY product_id, location_id;

-- Read-only reporting views (ADR 005).
CREATE SCHEMA IF NOT EXISTS reporting;
CREATE VIEW reporting.v_sales_daily AS
  SELECT date_trunc('day', occurred_at AT TIME ZONE 'Africa/Kigali')::date AS day,
         branch_id, COUNT(*) AS sales, SUM(total) AS total, SUM(tax_total) AS tax_total
  FROM "sale" GROUP BY 1, 2;
