-- CreateEnum
CREATE TYPE "PurchaseType" AS ENUM ('single', 'installments');

-- CreateEnum
CREATE TYPE "PurchaseStatus" AS ENUM ('active', 'cancelled');

-- CreateEnum
CREATE TYPE "InterestType" AS ENUM ('none', 'fixed', 'annual_rate');

-- CreateEnum
CREATE TYPE "AllocationType" AS ENUM ('single_purchase', 'installment');

CREATE TYPE "PaymentStatus" AS ENUM ('active', 'cancelled');

-- CreateTable
CREATE TABLE "card_purchases" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "card_id" UUID NOT NULL,
    "transaction_id" UUID,
    "description" VARCHAR(255) NOT NULL,
    "category" VARCHAR(120) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "purchase_date" DATE NOT NULL,
    "purchase_type" "PurchaseType" NOT NULL,
    "interest_type" "InterestType" NOT NULL DEFAULT 'none',
    "interest_amount" DECIMAL(18,2) NOT NULL DEFAULT 0,
    "annual_interest_rate" DECIMAL(8,4),
    "status" "PurchaseStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(3),

    CONSTRAINT "card_purchases_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "card_installments" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "purchase_id" UUID NOT NULL,
    "number" SMALLINT NOT NULL,
    "due_date" DATE NOT NULL,
    "principal_amount" DECIMAL(18,2) NOT NULL,
    "interest_amount" DECIMAL(18,2) NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "card_installments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "card_payments" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "card_id" UUID NOT NULL,
    "source_account_id" UUID NOT NULL,
    "transaction_id" UUID NOT NULL,
    "amount" DECIMAL(18,2) NOT NULL,
    "paid_at" DATE NOT NULL,
    "allocation_mode" VARCHAR(16) NOT NULL,
    "status" "PaymentStatus" NOT NULL DEFAULT 'active',
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "cancelled_at" TIMESTAMPTZ(3),

    CONSTRAINT "card_payments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "card_payment_allocations" (
    "id" UUID NOT NULL,
    "user_id" UUID NOT NULL,
    "payment_id" UUID NOT NULL,
    "type" "AllocationType" NOT NULL,
    "purchase_id" UUID,
    "installment_id" UUID,
    "amount" DECIMAL(18,2) NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "card_payment_allocations_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "card_purchases_transaction_id_key" ON "card_purchases"("transaction_id");

-- CreateIndex
CREATE INDEX "card_purchases_user_id_card_id_purchase_date_idx" ON "card_purchases"("user_id", "card_id", "purchase_date");

-- CreateIndex
CREATE UNIQUE INDEX "card_purchases_id_user_id_key" ON "card_purchases"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "card_purchases_transaction_id_user_id_key" ON "card_purchases"("transaction_id", "user_id");

-- CreateIndex
CREATE INDEX "card_installments_user_id_due_date_idx" ON "card_installments"("user_id", "due_date");

-- CreateIndex
CREATE UNIQUE INDEX "card_installments_id_user_id_key" ON "card_installments"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "card_installments_purchase_id_number_key" ON "card_installments"("purchase_id", "number");

-- CreateIndex
CREATE UNIQUE INDEX "card_payments_transaction_id_key" ON "card_payments"("transaction_id");

-- CreateIndex
CREATE INDEX "card_payments_user_id_card_id_paid_at_idx" ON "card_payments"("user_id", "card_id", "paid_at");

-- CreateIndex
CREATE UNIQUE INDEX "card_payments_id_user_id_key" ON "card_payments"("id", "user_id");

-- CreateIndex
CREATE UNIQUE INDEX "card_payments_transaction_id_user_id_key" ON "card_payments"("transaction_id", "user_id");

-- CreateIndex
CREATE INDEX "card_payment_allocations_user_id_purchase_id_idx" ON "card_payment_allocations"("user_id", "purchase_id");

-- CreateIndex
CREATE INDEX "card_payment_allocations_user_id_installment_id_idx" ON "card_payment_allocations"("user_id", "installment_id");

-- AddForeignKey
ALTER TABLE "card_purchases" ADD CONSTRAINT "card_purchases_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_purchases" ADD CONSTRAINT "card_purchases_card_id_user_id_fkey" FOREIGN KEY ("card_id", "user_id") REFERENCES "cards"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_purchases" ADD CONSTRAINT "card_purchases_transaction_id_user_id_fkey" FOREIGN KEY ("transaction_id", "user_id") REFERENCES "transactions"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_installments" ADD CONSTRAINT "card_installments_purchase_id_user_id_fkey" FOREIGN KEY ("purchase_id", "user_id") REFERENCES "card_purchases"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_payments" ADD CONSTRAINT "card_payments_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_payments" ADD CONSTRAINT "card_payments_card_id_user_id_fkey" FOREIGN KEY ("card_id", "user_id") REFERENCES "cards"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_payments" ADD CONSTRAINT "card_payments_source_account_id_user_id_fkey" FOREIGN KEY ("source_account_id", "user_id") REFERENCES "accounts"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_payments" ADD CONSTRAINT "card_payments_transaction_id_user_id_fkey" FOREIGN KEY ("transaction_id", "user_id") REFERENCES "transactions"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_payment_allocations" ADD CONSTRAINT "card_payment_allocations_payment_id_user_id_fkey" FOREIGN KEY ("payment_id", "user_id") REFERENCES "card_payments"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_payment_allocations" ADD CONSTRAINT "card_payment_allocations_purchase_id_user_id_fkey" FOREIGN KEY ("purchase_id", "user_id") REFERENCES "card_purchases"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "card_payment_allocations" ADD CONSTRAINT "card_payment_allocations_installment_id_user_id_fkey" FOREIGN KEY ("installment_id", "user_id") REFERENCES "card_installments"("id", "user_id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "card_purchases" ADD CONSTRAINT "card_purchases_amount_positive" CHECK ("amount" > 0);
ALTER TABLE "card_purchases" ADD CONSTRAINT "card_purchases_interest_valid" CHECK (
  ("purchase_type" = 'single' AND "interest_type" = 'none' AND "interest_amount" = 0 AND "annual_interest_rate" IS NULL)
  OR ("purchase_type" = 'installments' AND (
    ("interest_type" = 'none' AND "interest_amount" = 0 AND "annual_interest_rate" IS NULL)
    OR ("interest_type" = 'fixed' AND "interest_amount" > 0 AND "annual_interest_rate" IS NULL)
    OR ("interest_type" = 'annual_rate' AND "interest_amount" >= 0 AND "annual_interest_rate" > 0 AND "annual_interest_rate" <= 1000)
  ))
);
ALTER TABLE "card_purchases" ADD CONSTRAINT "card_purchases_status_consistency" CHECK (
  ("status" = 'active' AND "cancelled_at" IS NULL)
  OR ("status" = 'cancelled' AND "cancelled_at" IS NOT NULL)
);
ALTER TABLE "card_installments" ADD CONSTRAINT "card_installments_amounts_valid" CHECK (
  "number" BETWEEN 1 AND 120 AND "principal_amount" >= 0 AND "interest_amount" >= 0
  AND "amount" > 0 AND "amount" = "principal_amount" + "interest_amount"
);
ALTER TABLE "card_payments" ADD CONSTRAINT "card_payments_valid" CHECK (
  "amount" > 0 AND "allocation_mode" IN ('automatic', 'manual')
);
ALTER TABLE "card_payments" ADD CONSTRAINT "card_payments_status_consistency" CHECK (
  ("status" = 'active' AND "cancelled_at" IS NULL)
  OR ("status" = 'cancelled' AND "cancelled_at" IS NOT NULL)
);
ALTER TABLE "card_payment_allocations" ADD CONSTRAINT "card_payment_allocations_valid" CHECK (
  "amount" > 0 AND (
    ("type" = 'single_purchase' AND "purchase_id" IS NOT NULL AND "installment_id" IS NULL)
    OR ("type" = 'installment' AND "purchase_id" IS NULL AND "installment_id" IS NOT NULL)
  )
);
