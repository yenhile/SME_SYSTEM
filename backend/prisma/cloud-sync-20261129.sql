-- Brings a database restored from the 16/11/2026 local dump (plus portal-intake-close.sql) up to the
-- local schema of 29/11/2026. Additive and repeatable: adds the appraisal reviewer columns (DEC-15);
-- no existing row, column, enum value or constraint is changed or removed. Business data is not touched.
-- Run as one script (psql -v ON_ERROR_STOP=1 -f, or prisma db execute --file); it runs in a single transaction.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid
    WHERE t.typname = 'PortalRequestStatus' AND e.enumlabel = 'CLOSED'
  ) OR (
    SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'portal_requests'
      AND column_name IN ('closed_at', 'closed_by', 'closed_reason')
  ) <> 3 THEN
    RAISE EXCEPTION 'Thiếu portal-intake-close.sql: áp file đó trước rồi chạy lại.';
  END IF;
END $$;

ALTER TABLE "loan_applications" ADD COLUMN IF NOT EXISTS "reviewer_id" TEXT;
ALTER TABLE "loan_applications" ADD COLUMN IF NOT EXISTS "review_hold_by" TEXT;
ALTER TABLE "loan_applications" ADD COLUMN IF NOT EXISTS "review_hold_until" TIMESTAMP(3);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loan_applications_reviewer_id_fkey') THEN
    ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_reviewer_id_fkey"
      FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loan_applications_review_hold_by_fkey') THEN
    ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_review_hold_by_fkey"
      FOREIGN KEY ("review_hold_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "loan_applications_reviewer_id_idx" ON "loan_applications"("reviewer_id");

DO $$
BEGIN
  IF (
    SELECT count(*) FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'loan_applications'
      AND column_name IN ('reviewer_id', 'review_hold_by', 'review_hold_until')
  ) <> 3
  OR (
    SELECT count(*) FROM pg_constraint
    WHERE conname IN ('loan_applications_reviewer_id_fkey', 'loan_applications_review_hold_by_fkey')
  ) <> 2
  OR NOT EXISTS (
    SELECT 1 FROM pg_indexes WHERE schemaname = 'public' AND indexname = 'loan_applications_reviewer_id_idx'
  ) THEN
    RAISE EXCEPTION 'Kiểm tra sau khi áp không đạt: thiếu cột, khóa ngoại hoặc index người thẩm định.';
  END IF;
END $$;

COMMIT;
