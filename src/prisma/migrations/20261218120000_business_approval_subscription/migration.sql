-- Aprobación manual de negocios por el admin + vigencia (prueba / mes pagado).

-- CreateEnum
CREATE TYPE "BusinessApprovalStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "Business"
  ADD COLUMN "approvalStatus" "BusinessApprovalStatus" NOT NULL DEFAULT 'PENDING',
  ADD COLUMN "approvedAt" TIMESTAMP(3),
  ADD COLUMN "rejectionReason" TEXT,
  ADD COLUMN "subscriptionEndsAt" TIMESTAMP(3);

-- Los negocios que ya existían siguen operando: quedan aprobados con 30 días
-- de vigencia para que el admin decida luego cuánto extenderlos.
UPDATE "Business"
SET "approvalStatus" = 'APPROVED',
    "approvedAt" = NOW(),
    "subscriptionEndsAt" = NOW() + INTERVAL '30 days';
