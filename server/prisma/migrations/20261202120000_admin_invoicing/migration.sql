-- Admin invoicing (docs/INVOICING.md): proforma invoices and proforma-based tax invoices.
-- Additive only. invoices.user_id becomes nullable (a lead may pay before having an account);
-- existing rows keep their user. Rollback: drop table proforma_invoices and the new invoices
-- columns; set user_id NOT NULL again only if no row has it null.

-- AlterTable
ALTER TABLE "invoices" ADD COLUMN     "buyer_address" TEXT,
ADD COLUMN     "buyer_company" TEXT,
ADD COLUMN     "buyer_state_code" TEXT,
ADD COLUMN     "lines" JSONB,
ADD COLUMN     "payment_method" TEXT,
ADD COLUMN     "payment_reference" TEXT,
ADD COLUMN     "proforma_id" TEXT,
ADD COLUMN     "seller_snapshot" JSONB,
ALTER COLUMN "user_id" DROP NOT NULL;

-- CreateTable
CREATE TABLE "proforma_invoices" (
    "id" TEXT NOT NULL,
    "number" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'draft',
    "user_id" TEXT,
    "crm_deal_id" TEXT,
    "crm_invoice_request_id" TEXT,
    "buyer_name" TEXT NOT NULL,
    "buyer_company" TEXT,
    "buyer_email" TEXT NOT NULL,
    "buyer_phone" TEXT,
    "buyer_gstin" TEXT,
    "buyer_address" TEXT,
    "buyer_state_code" TEXT NOT NULL,
    "seller_snapshot" JSONB NOT NULL,
    "lines" JSONB NOT NULL,
    "gst_rate" DOUBLE PRECISION NOT NULL DEFAULT 18,
    "gst_mode" TEXT NOT NULL,
    "list_paise" INTEGER NOT NULL,
    "discount_paise" INTEGER NOT NULL DEFAULT 0,
    "total_paise" INTEGER NOT NULL,
    "taxable_paise" INTEGER NOT NULL,
    "cgst_paise" INTEGER NOT NULL DEFAULT 0,
    "sgst_paise" INTEGER NOT NULL DEFAULT 0,
    "igst_paise" INTEGER NOT NULL DEFAULT 0,
    "due_date" TIMESTAMP(3),
    "notes" TEXT,
    "payment_link_id" TEXT,
    "razorpay_link_id" TEXT,
    "pay_url" TEXT,
    "link_expires_at" TIMESTAMP(3),
    "sent_at" TIMESTAMP(3),
    "sent_to" TEXT,
    "paid_at" TIMESTAMP(3),
    "payment_method" TEXT,
    "payment_reference" TEXT,
    "paid_amount_paise" INTEGER,
    "fulfilment" TEXT NOT NULL DEFAULT 'not_needed',
    "tax_invoice_emailed_at" TIMESTAMP(3),
    "cancelled_at" TIMESTAMP(3),
    "cancel_reason" TEXT,
    "created_by_staff_id" TEXT NOT NULL,
    "created_by_email" TEXT NOT NULL,
    "created_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "proforma_invoices_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "proforma_invoices_number_key" ON "proforma_invoices"("number");

-- CreateIndex
CREATE UNIQUE INDEX "proforma_invoices_crm_invoice_request_id_key" ON "proforma_invoices"("crm_invoice_request_id");

-- CreateIndex
CREATE UNIQUE INDEX "proforma_invoices_payment_link_id_key" ON "proforma_invoices"("payment_link_id");

-- CreateIndex
CREATE UNIQUE INDEX "proforma_invoices_razorpay_link_id_key" ON "proforma_invoices"("razorpay_link_id");

-- CreateIndex
CREATE UNIQUE INDEX "proforma_invoices_payment_reference_key" ON "proforma_invoices"("payment_reference");

-- CreateIndex
CREATE INDEX "proforma_invoices_status_created_at_idx" ON "proforma_invoices"("status", "created_at");

-- CreateIndex
CREATE INDEX "proforma_invoices_user_id_idx" ON "proforma_invoices"("user_id");

-- CreateIndex
CREATE INDEX "proforma_invoices_crm_deal_id_idx" ON "proforma_invoices"("crm_deal_id");

-- CreateIndex
CREATE UNIQUE INDEX "invoices_proforma_id_key" ON "invoices"("proforma_id");

-- AddForeignKey
ALTER TABLE "invoices" ADD CONSTRAINT "invoices_proforma_id_fkey" FOREIGN KEY ("proforma_id") REFERENCES "proforma_invoices"("id") ON DELETE SET NULL ON UPDATE CASCADE;

