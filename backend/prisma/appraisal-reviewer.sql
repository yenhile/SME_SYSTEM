-- Additive, repeatable: who holds (temporary, expires) or has taken (until decision) an application at the appraisal stage.
BEGIN;
ALTER TABLE "loan_applications" ADD COLUMN IF NOT EXISTS "reviewer_id" TEXT;
ALTER TABLE "loan_applications" ADD COLUMN IF NOT EXISTS "review_hold_by" TEXT;
ALTER TABLE "loan_applications" ADD COLUMN IF NOT EXISTS "review_hold_until" TIMESTAMP(3);
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loan_applications_reviewer_id_fkey') THEN
    ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_reviewer_id_fkey" FOREIGN KEY ("reviewer_id") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'loan_applications_review_hold_by_fkey') THEN
    ALTER TABLE "loan_applications" ADD CONSTRAINT "loan_applications_review_hold_by_fkey" FOREIGN KEY ("review_hold_by") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE NO ACTION;
  END IF;
END $$;
CREATE INDEX IF NOT EXISTS "loan_applications_reviewer_id_idx" ON "loan_applications"("reviewer_id");
COMMIT;
