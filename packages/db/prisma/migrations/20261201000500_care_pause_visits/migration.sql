-- ADR-097 (revisione): la pausa che ha annullato una visita di Floral Care. «Riprendi» rimette
-- proprio le visite di quella pausa (non le righe lasciate da una pausa di prima), nel loro giorno.

-- AlterTable
ALTER TABLE "CareVisit" ADD COLUMN     "pauseId" UUID;

-- CreateIndex
CREATE INDEX "CareVisit_tenantId_pauseId_idx" ON "CareVisit"("tenantId", "pauseId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerSubscriptionPause_tenantId_id_key" ON "CustomerSubscriptionPause"("tenantId", "id");

-- AddForeignKey (NO ACTION: la cancellazione della fioreria porta via pause e visite insieme)
ALTER TABLE "CareVisit" ADD CONSTRAINT "CareVisit_tenantId_pauseId_fkey" FOREIGN KEY ("tenantId", "pauseId") REFERENCES "CustomerSubscriptionPause"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- La pausa solo sulle visite annullate dalla pausa.
ALTER TABLE "CareVisit" ADD CONSTRAINT "CareVisit_pause_check"
  CHECK ("pauseId" IS NULL OR ("status" = 'CANCELLED' AND "cancelReason" = 'PAUSE'));
