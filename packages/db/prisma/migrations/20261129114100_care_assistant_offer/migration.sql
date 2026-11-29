-- M6-3a «L'offerta, il contratto e il canone» (ADR-085, ADR-090).
--  - Impostazioni → Floral Care: l'offerta dell'assistente ai clienti (domande comprese ogni mese,
--    canone, pacchetto facoltativo); 0 domande = non offerto. I prezzi li decide la fioreria.
--  - Il contratto copia l'offerta (nella bozza e alla conferma, o con «Attiva l'assistente»): il
--    portale non legge le Impostazioni.
--  - La prenotazione dalla vetrina tiene l'offerta vista (domande al mese e canone).
--  - Le domande del mese sono una riga `MONTHLY` di AssistantCreditAllocation, una per contratto e
--    mese, con il canone come prezzo; il canone entra nell'addebito come riga `ASSISTANT` legata a
--    quella riga, una volta sola.

-- AlterTable
ALTER TABLE "AssistantCreditAllocation" ADD COLUMN     "period" DATE,
ADD COLUMN     "priceMinor" INTEGER NOT NULL DEFAULT 0;

-- AlterTable
ALTER TABLE "CareBookingRequest" ADD COLUMN     "assistant" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "assistantMonthlyCredits" INTEGER,
ADD COLUMN     "assistantMonthlyFeeMinor" INTEGER;

-- AlterTable
ALTER TABLE "CareChargeLine" ADD COLUMN     "assistantAllocationId" UUID;

-- AlterTable
ALTER TABLE "CareSettings" ADD COLUMN     "assistantMonthlyCredits" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "assistantMonthlyFeeMinor" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "assistantPackCredits" INTEGER,
ADD COLUMN     "assistantPackPriceMinor" INTEGER;

-- AlterTable
ALTER TABLE "CustomerSubscription" ADD COLUMN     "assistantEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "assistantMonthlyCredits" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "assistantMonthlyFeeMinor" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "assistantPackCredits" INTEGER,
ADD COLUMN     "assistantPackPriceMinor" INTEGER;

-- CreateIndex
CREATE UNIQUE INDEX "AssistantCreditAllocation_tenantId_subscriptionId_id_key" ON "AssistantCreditAllocation"("tenantId", "subscriptionId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CareChargeLine_tenantId_assistantAllocationId_key" ON "CareChargeLine"("tenantId", "assistantAllocationId");

-- AddForeignKey
ALTER TABLE "CareChargeLine" ADD CONSTRAINT "CareChargeLine_tenantId_subscriptionId_assistantAllocation_fkey" FOREIGN KEY ("tenantId", "subscriptionId", "assistantAllocationId") REFERENCES "AssistantCreditAllocation"("tenantId", "subscriptionId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- -----------------------------------------------------------------------------
-- Vincoli (Prisma non li vede)
-- -----------------------------------------------------------------------------

-- L'offerta delle Impostazioni: o niente, o le domande al mese (1–100) con il canone (anche 0) e il
-- pacchetto intero (domande 1–500 e prezzo sopra 0) o assente. I NULL si controllano a parte: un
-- CHECK con un NULL passa.
ALTER TABLE "CareSettings" ADD CONSTRAINT "CareSettings_assistant_check" CHECK (
  (
    "assistantMonthlyCredits" = 0
    AND "assistantMonthlyFeeMinor" = 0
    AND "assistantPackCredits" IS NULL
    AND "assistantPackPriceMinor" IS NULL
  )
  OR (
    "assistantMonthlyCredits" BETWEEN 1 AND 100
    AND "assistantMonthlyFeeMinor" BETWEEN 0 AND 1000000000
    AND (
      ("assistantPackCredits" IS NULL AND "assistantPackPriceMinor" IS NULL)
      OR (
        "assistantPackCredits" IS NOT NULL
        AND "assistantPackPriceMinor" IS NOT NULL
        AND "assistantPackCredits" BETWEEN 1 AND 500
        AND "assistantPackPriceMinor" BETWEEN 1 AND 1000000000
      )
    )
  )
);

-- Il contratto: spento senza offerta; acceso (solo Floral Care) con un'offerta come sopra.
ALTER TABLE "CustomerSubscription" ADD CONSTRAINT "CustomerSubscription_assistant_check" CHECK (
  (
    NOT "assistantEnabled"
    AND "assistantMonthlyCredits" = 0
    AND "assistantMonthlyFeeMinor" = 0
    AND "assistantPackCredits" IS NULL
    AND "assistantPackPriceMinor" IS NULL
  )
  OR (
    "assistantEnabled"
    AND "kind" = 'CARE'
    AND "assistantMonthlyCredits" BETWEEN 1 AND 100
    AND "assistantMonthlyFeeMinor" BETWEEN 0 AND 1000000000
    AND (
      ("assistantPackCredits" IS NULL AND "assistantPackPriceMinor" IS NULL)
      OR (
        "assistantPackCredits" IS NOT NULL
        AND "assistantPackPriceMinor" IS NOT NULL
        AND "assistantPackCredits" BETWEEN 1 AND 500
        AND "assistantPackPriceMinor" BETWEEN 1 AND 1000000000
      )
    )
  )
);

-- La prenotazione: l'assistente scelto porta con sé l'offerta vista.
ALTER TABLE "CareBookingRequest" ADD CONSTRAINT "CareBookingRequest_assistant_check" CHECK (
  (NOT "assistant" AND "assistantMonthlyCredits" IS NULL AND "assistantMonthlyFeeMinor" IS NULL)
  OR (
    "assistant"
    AND "assistantMonthlyCredits" IS NOT NULL
    AND "assistantMonthlyFeeMinor" IS NOT NULL
    AND "assistantMonthlyCredits" BETWEEN 1 AND 100
    AND "assistantMonthlyFeeMinor" BETWEEN 0 AND 1000000000
  )
);

-- I crediti per tipo: regali da 1 a 500 e resi negativi, senza prezzo né mese; le domande del mese
-- (1–100) con il primo giorno del loro mese e il canone (anche 0). Il pacchetto arriva con M6-3b.
ALTER TABLE "AssistantCreditAllocation" DROP CONSTRAINT "AssistantCreditAllocation_credits_check";
ALTER TABLE "AssistantCreditAllocation" ADD CONSTRAINT "AssistantCreditAllocation_credits_check"
  CHECK (
    ("kind" = 'GIVE' AND "credits" BETWEEN 1 AND 500 AND "priceMinor" = 0 AND "period" IS NULL)
    OR ("kind" = 'RETURN_ENDED' AND "credits" < 0 AND "priceMinor" = 0 AND "period" IS NULL)
    OR (
      "kind" = 'MONTHLY'
      AND "credits" BETWEEN 1 AND 100
      AND "priceMinor" BETWEEN 0 AND 1000000000
      AND "period" IS NOT NULL
      AND extract(day FROM "period") = 1
    )
  );

-- Le domande di un mese arrivano una volta sola per contratto.
CREATE UNIQUE INDEX "AssistantCreditAllocation_monthly_key"
  ON "AssistantCreditAllocation"("tenantId", "subscriptionId", "period")
  WHERE "kind" = 'MONTHLY';

-- Le righe del cargo, ora con l'assistente: una riga per canone o pacchetto, positiva, legata alla
-- sua allocazione (l'indice unico la fa entrare una volta sola).
ALTER TABLE "CareChargeLine" DROP CONSTRAINT "CareChargeLine_values_check";
ALTER TABLE "CareChargeLine" ADD CONSTRAINT "CareChargeLine_values_check" CHECK (
  "position" >= 0
  AND "quantity" BETWEEN 1 AND 1000
  AND "unitPriceMinor" BETWEEN 0 AND 1000000000
  AND "amountMinor" BETWEEN -1000000000 AND 1000000000
  AND ("label" IS NULL OR char_length("label") BETWEEN 1 AND 120)
  AND (("kind" = 'VISIT_CREDIT') = ("creditReason" IS NOT NULL))
  AND (("kind" = 'CREDIT_CARRIED_IN') = ("sourceChargeId" IS NOT NULL))
  AND (("kind" = 'ONE_TIME_SERVICE') = ("serviceResultId" IS NOT NULL))
  AND (("kind" = 'ONE_TIME_SERVICE') = ("serviceId" IS NOT NULL))
  AND (("kind" = 'ADJUSTMENT') = ("adjustmentId" IS NOT NULL))
  AND (("kind" = 'ASSISTANT') = ("assistantAllocationId" IS NOT NULL))
  AND (("kind" IN ('VISIT_DEBIT', 'VISIT_CREDIT', 'EXTRA_VISIT')) = ("visitId" IS NOT NULL))
  AND (
    ("kind" = 'VISITS' AND "amountMinor" = "quantity" * "unitPriceMinor")
    OR ("kind" IN ('VISIT_DEBIT', 'EXTRA_VISIT', 'ONE_TIME_SERVICE', 'CREDIT_CARRIED_OUT', 'ASSISTANT')
        AND "quantity" = 1 AND "amountMinor" = "unitPriceMinor" AND "amountMinor" > 0)
    OR ("kind" IN ('VISIT_CREDIT', 'CREDIT_CARRIED_IN')
        AND "quantity" = 1 AND "amountMinor" = -"unitPriceMinor" AND "amountMinor" < 0)
    OR ("kind" = 'ADJUSTMENT'
        AND "quantity" = 1 AND "amountMinor" <> 0 AND "unitPriceMinor" = abs("amountMinor")
        AND "label" IS NOT NULL)
  )
  AND ("kind" NOT IN ('VISIT_DEBIT', 'VISIT_CREDIT', 'EXTRA_VISIT', 'ONE_TIME_SERVICE')
       OR "visitDate" IS NOT NULL)
);

-- -----------------------------------------------------------------------------
-- Lavoro di ogni giorno: i contratti attivi con l'assistente a cui mancano le domande del mese
-- (il mese nell'ora della loro fioreria), nelle fiorerie attive. Prima degli addebiti, così il
-- canone del mese entra nel suo addebito.
-- -----------------------------------------------------------------------------

CREATE FUNCTION app_care_assistant_monthly_due(max_rows integer)
RETURNS TABLE (tenant_id uuid, subscription_id uuid, period date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT s."tenantId", s.id, date_trunc('month', (now() AT TIME ZONE t.timezone))::date
    FROM "CustomerSubscription" s
    JOIN "Tenant" t ON t.id = s."tenantId"
    WHERE s.kind = 'CARE'
      AND s.status = 'ACTIVE'
      AND s."assistantEnabled"
      AND t.status = 'ACTIVE'
      AND NOT EXISTS (
        SELECT 1
        FROM "AssistantCreditAllocation" a
        WHERE a."tenantId" = s."tenantId"
          AND a."subscriptionId" = s.id
          AND a.kind = 'MONTHLY'
          AND a.period = date_trunc('month', (now() AT TIME ZONE t.timezone))::date
      )
    ORDER BY s.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- -----------------------------------------------------------------------------
-- Addebiti: un contratto finito si guarda anche finché ha un canone o un pacchetto da cobrar, così
-- entra nel cargo finale. Il resto è come nella migrazione degli ajustes.
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_care_contracts_to_charge(max_rows integer)
RETURNS TABLE (tenant_id uuid, subscription_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT s."tenantId", s.id
    FROM "CustomerSubscription" s
    JOIN "Tenant" t ON t.id = s."tenantId"
    WHERE s.kind = 'CARE'
      AND t.status = 'ACTIVE'
      AND s."confirmedAt" IS NOT NULL
      AND date_trunc('month', s."startDate")::date
        <= date_trunc('month', (now() AT TIME ZONE t.timezone))::date
      AND (
        s."chargedThrough" IS NULL
        OR s."chargedThrough" < date_trunc('month', (now() AT TIME ZONE t.timezone))::date
      )
      AND (
        s.status IN ('ACTIVE', 'PAUSED')
        OR (
          s.status = 'ENDED'
          AND (
            EXISTS (
              SELECT 1
              FROM "CareVisit" v
              LEFT JOIN "CareVisitBilling" b
                ON b."tenantId" = v."tenantId" AND b."visitId" = v.id
              WHERE v."tenantId" = s."tenantId"
                AND v."subscriptionId" = s.id
                AND b."stableAt" IS NULL
            )
            OR EXISTS (
              SELECT 1
              FROM "CareChargeLine" o
              WHERE o."tenantId" = s."tenantId"
                AND o."subscriptionId" = s.id
                AND o.kind = 'CREDIT_CARRIED_OUT'
                AND NOT EXISTS (
                  SELECT 1
                  FROM "CareChargeLine" i
                  WHERE i."tenantId" = o."tenantId"
                    AND i.kind = 'CREDIT_CARRIED_IN'
                    AND i."sourceChargeId" = o."chargeId"
                )
            )
            OR EXISTS (
              SELECT 1
              FROM "CareChargeAdjustment" a
              WHERE a."tenantId" = s."tenantId"
                AND a."subscriptionId" = s.id
                AND a."removedAt" IS NULL
                AND NOT EXISTS (
                  SELECT 1
                  FROM "CareChargeLine" l
                  WHERE l."tenantId" = a."tenantId" AND l."adjustmentId" = a.id
                )
            )
            OR EXISTS (
              SELECT 1
              FROM "AssistantCreditAllocation" c
              WHERE c."tenantId" = s."tenantId"
                AND c."subscriptionId" = s.id
                AND c."priceMinor" > 0
                AND NOT EXISTS (
                  SELECT 1
                  FROM "CareChargeLine" l
                  WHERE l."tenantId" = c."tenantId" AND l."assistantAllocationId" = c.id
                )
            )
          )
        )
      )
    ORDER BY s."chargedThrough" NULLS FIRST, s.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
