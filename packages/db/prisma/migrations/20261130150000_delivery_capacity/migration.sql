-- Marketplace M4-2 «Capienza, giorni di punta e zona» (ADR-093): ordini al massimo per fascia e per
-- giorno, e i giorni preparati con i loro limiti. La zona di consegna (l'ultima fascia di costo, se
-- no il raggio) si calcola nel dominio da quello che la ricerca legge già: nessuna funzione cambia.

-- -----------------------------------------------------------------------------
-- Ordini al massimo per fascia e per giorno (null = senza limite)
-- -----------------------------------------------------------------------------

ALTER TABLE "DeliveryWindow" ADD COLUMN "capacity" INTEGER;

ALTER TABLE "DeliveryWindow"
  ADD CONSTRAINT "DeliveryWindow_capacity_check"
    CHECK ("capacity" IS NULL OR "capacity" BETWEEN 1 AND 200);

ALTER TABLE "Tenant" ADD COLUMN "deliveryDailyCapacity" INTEGER;

ALTER TABLE "Tenant"
  ADD CONSTRAINT "Tenant_deliveryDailyCapacity_check"
    CHECK ("deliveryDailyCapacity" IS NULL OR "deliveryDailyCapacity" BETWEEN 1 AND 1000);

-- -----------------------------------------------------------------------------
-- Giorni preparati («Prepara il giorno»): i loro limiti sostituiscono quelli di sempre
-- -----------------------------------------------------------------------------

CREATE TABLE "DeliveryDayPlan" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "dailyCapacity" INTEGER,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DeliveryDayPlan_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "DeliveryDayPlan_tenantId_id_key" ON "DeliveryDayPlan"("tenantId", "id");
CREATE UNIQUE INDEX "DeliveryDayPlan_tenantId_date_key" ON "DeliveryDayPlan"("tenantId", "date");

ALTER TABLE "DeliveryDayPlan"
  ADD CONSTRAINT "DeliveryDayPlan_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DeliveryDayPlan"
  ADD CONSTRAINT "DeliveryDayPlan_dailyCapacity_check"
    CHECK ("dailyCapacity" IS NULL OR "dailyCapacity" BETWEEN 1 AND 1000);

SELECT app_enable_tenant_rls('"DeliveryDayPlan"');

-- Le fasce di un giorno preparato: quelle assenti quel giorno sono senza limite. La fascia si
-- cancella davvero (come oggi): con lei se ne vanno i suoi limiti dei giorni preparati.
CREATE TABLE "DeliveryDayWindowCapacity" (
    "tenantId" UUID NOT NULL,
    "planId" UUID NOT NULL,
    "windowId" UUID NOT NULL,
    "capacity" INTEGER NOT NULL,

    CONSTRAINT "DeliveryDayWindowCapacity_pkey" PRIMARY KEY ("planId","windowId")
);

CREATE INDEX "DeliveryDayWindowCapacity_tenantId_windowId_idx"
  ON "DeliveryDayWindowCapacity"("tenantId", "windowId");

ALTER TABLE "DeliveryDayWindowCapacity"
  ADD CONSTRAINT "DeliveryDayWindowCapacity_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DeliveryDayWindowCapacity"
  ADD CONSTRAINT "DeliveryDayWindowCapacity_tenantId_planId_fkey"
    FOREIGN KEY ("tenantId", "planId") REFERENCES "DeliveryDayPlan"("tenantId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DeliveryDayWindowCapacity"
  ADD CONSTRAINT "DeliveryDayWindowCapacity_tenantId_windowId_fkey"
    FOREIGN KEY ("tenantId", "windowId") REFERENCES "DeliveryWindow"("tenantId", "id")
    ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "DeliveryDayWindowCapacity"
  ADD CONSTRAINT "DeliveryDayWindowCapacity_capacity_check"
    CHECK ("capacity" BETWEEN 1 AND 200);

SELECT app_enable_tenant_rls('"DeliveryDayWindowCapacity"');
