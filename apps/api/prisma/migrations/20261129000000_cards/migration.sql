CREATE TYPE "CardType" AS ENUM ('debit', 'credit');
CREATE TYPE "CardStatus" AS ENUM ('active', 'archived');

CREATE TABLE "cards" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "institution_id" UUID NOT NULL,
    "name" VARCHAR(120) NOT NULL,
    "type" "CardType" NOT NULL,
    "linked_account_id" UUID,
    "payment_account_id" UUID,
    "credit_limit" DECIMAL(18,2),
    "cutoff_day" SMALLINT,
    "payment_due_day" SMALLINT,
    "status" "CardStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,
    "archived_at" TIMESTAMPTZ(3),
    CONSTRAINT "cards_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "cards_name_nonempty" CHECK (length(btrim("name")) > 0),
    CONSTRAINT "cards_type_fields" CHECK (
      ("type" = 'debit' AND "linked_account_id" IS NOT NULL
        AND "payment_account_id" IS NULL AND "credit_limit" IS NULL
        AND "cutoff_day" IS NULL AND "payment_due_day" IS NULL)
      OR
      ("type" = 'credit' AND "linked_account_id" IS NULL
        AND "credit_limit" > 0
        AND "cutoff_day" BETWEEN 1 AND 31
        AND "payment_due_day" BETWEEN 1 AND 31)
    ),
    CONSTRAINT "cards_archive_consistency" CHECK (
      ("status" = 'active' AND "archived_at" IS NULL)
      OR ("status" = 'archived' AND "archived_at" IS NOT NULL)
    )
);

CREATE UNIQUE INDEX "cards_id_user_id_key" ON "cards"("id", "user_id");
CREATE INDEX "cards_user_id_status_idx" ON "cards"("user_id", "status");
CREATE INDEX "cards_user_id_institution_id_idx" ON "cards"("user_id", "institution_id");
CREATE UNIQUE INDEX "cards_active_name_unique" ON "cards"("user_id", lower("name")) WHERE "status" = 'active';

ALTER TABLE "cards" ADD CONSTRAINT "cards_user_id_fkey"
  FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "cards" ADD CONSTRAINT "cards_institution_id_user_id_fkey"
  FOREIGN KEY ("institution_id", "user_id") REFERENCES "institutions"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "cards" ADD CONSTRAINT "cards_linked_account_id_user_id_fkey"
  FOREIGN KEY ("linked_account_id", "user_id") REFERENCES "accounts"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;
ALTER TABLE "cards" ADD CONSTRAINT "cards_payment_account_id_user_id_fkey"
  FOREIGN KEY ("payment_account_id", "user_id") REFERENCES "accounts"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;
