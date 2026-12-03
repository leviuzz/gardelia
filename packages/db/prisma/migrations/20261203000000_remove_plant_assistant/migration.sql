-- ADR-104 (founder, 03/12): l'Asistente de plantas e i suoi crediti escono dal progetto. Gardelia
-- Care arriverà dopo il lancio come app sua. Restano i dati di cura delle piante
-- (`CanonicalFlower.care`), le immagini con l'IA e i loro crediti, l'interruttore delle immagini.
--
--  1. Le righe `ASSISTANT` degli addebiti già emessi sono soldi: non si cancellano. Ognuna diventa un
--     ajuste già cobrado (`CareChargeAdjustment` «Asistente de plantas», con il mese se c'era) e la
--     riga passa a `ADJUSTMENT` con lo stesso importo: il totale dell'addebito non cambia.
--  2. Via i crediti `PLANT_ASSISTANT` comprati dalle fiorerie (solo dati di prova, fase di test;
--     il registro li ricorda).
--  3. Via tabelle, funzioni, colonne, vincoli e valori degli enum dell'assistente. Le foto dei casi
--     restano nello storage come file orfani di prova (scritto in ADR-104).
--  4. `app_care_contracts_to_charge` e `app_care_photos_to_purge` tornano come prima
--     dell'assistente (20261125100000_care_collections_adjustments e 20261124183700_care_visit_work).

-- -----------------------------------------------------------------------------
-- 1–2. Dati (con la RLS aperta: FORCE ROW LEVEL SECURITY vale anche per le migrazioni)
-- -----------------------------------------------------------------------------
SELECT set_config('app.bypass_rls', 'on', false);

CREATE TEMP TABLE "_assistant_line_adjustment" AS
SELECT
  l.id AS line_id,
  gen_random_uuid() AS adjustment_id,
  l."tenantId" AS tenant_id,
  l."subscriptionId" AS subscription_id,
  l."amountMinor" AS amount_minor,
  c.currency AS currency,
  CASE
    WHEN l."visitDate" IS NULL THEN 'Asistente de plantas'
    ELSE 'Asistente de plantas · ' || to_char(l."visitDate", 'MM/YYYY')
  END AS reason,
  l."createdAt" AS created_at
FROM "CareChargeLine" l
JOIN "CareCharge" c ON c."tenantId" = l."tenantId" AND c.id = l."chargeId"
WHERE l.kind = 'ASSISTANT';

INSERT INTO "CareChargeAdjustment" (
  id, "tenantId", "subscriptionId", "amountMinor", currency, reason, "createdById", "createdAt"
)
SELECT adjustment_id, tenant_id, subscription_id, amount_minor, currency, reason, NULL, created_at
FROM "_assistant_line_adjustment";

UPDATE "CareChargeLine" l
SET kind = 'ADJUSTMENT',
    "adjustmentId" = m.adjustment_id,
    "assistantAllocationId" = NULL,
    label = m.reason,
    "visitDate" = NULL
FROM "_assistant_line_adjustment" m
WHERE l.id = m.line_id;

DROP TABLE "_assistant_line_adjustment";

DELETE FROM "AiCreditGrant" WHERE feature = 'PLANT_ASSISTANT';

SELECT set_config('app.bypass_rls', '', false);

-- -----------------------------------------------------------------------------
-- 3. Funzioni, tabelle e tipi dell'assistente
-- -----------------------------------------------------------------------------
DROP FUNCTION app_assistant_spend_since(timestamptz);
DROP FUNCTION app_portal_assistant_credits(timestamptz);
DROP FUNCTION app_portal_assistant_reserve(integer);
DROP FUNCTION app_portal_assistant_release(uuid);
DROP FUNCTION app_portal_assistant_request(uuid);
DROP FUNCTION app_buyer_assistant_answers();
DROP FUNCTION app_buyer_assistant_requests();
DROP FUNCTION app_care_assistant_monthly_due(integer);

-- Le righe degli addebiti non portano più un'allocazione dei crediti.
ALTER TABLE "CareChargeLine" DROP CONSTRAINT "CareChargeLine_tenantId_subscriptionId_assistantAllocation_fkey";
DROP INDEX "CareChargeLine_tenantId_assistantAllocationId_key";
ALTER TABLE "CareChargeLine" DROP CONSTRAINT "CareChargeLine_values_check";
ALTER TABLE "CareChargeLine" DROP COLUMN "assistantAllocationId";

-- Le tabelle, con le loro policy, i vincoli e gli indici (le figlie prima).
DROP TABLE "AssistantCreditRequest";
DROP TABLE "AssistantCreditHold";
DROP TABLE "AssistantCreditAllocation";
DROP TABLE "AssistantCall";
DROP TABLE "AssistantAnswer";
DROP TABLE "AssistantCase";

DROP TYPE "AssistantChannel";
DROP TYPE "AssistantCallKind";
DROP TYPE "AssistantCallStatus";
DROP TYPE "AssistantQuestionKind";
DROP TYPE "AssistantCreditKind";

-- La chiave composita della pianta serviva solo ai casi dell'assistente.
DROP INDEX "CarePlant_tenantId_subscriptionId_id_key";

-- L'offerta delle Impostazioni, quella copiata nei contratti e quella vista nella prenotazione.
ALTER TABLE "CareSettings" DROP CONSTRAINT "CareSettings_assistant_check";
ALTER TABLE "CareSettings"
  DROP COLUMN "assistantMonthlyCredits",
  DROP COLUMN "assistantMonthlyFeeMinor",
  DROP COLUMN "assistantPackCredits",
  DROP COLUMN "assistantPackPriceMinor";

ALTER TABLE "CustomerSubscription" DROP CONSTRAINT "CustomerSubscription_assistant_check";
ALTER TABLE "CustomerSubscription"
  DROP COLUMN "assistantEnabled",
  DROP COLUMN "assistantMonthlyCredits",
  DROP COLUMN "assistantMonthlyFeeMinor",
  DROP COLUMN "assistantPackCredits",
  DROP COLUMN "assistantPackPriceMinor";

ALTER TABLE "CareBookingRequest" DROP CONSTRAINT "CareBookingRequest_assistant_check";
ALTER TABLE "CareBookingRequest"
  DROP COLUMN "assistant",
  DROP COLUMN "assistantMonthlyCredits",
  DROP COLUMN "assistantMonthlyFeeMinor";

-- L'interruttore dell'assistente nel pannello della piattaforma.
ALTER TABLE "PlatformSettings" DROP COLUMN "plantAssistantPaused";

-- -----------------------------------------------------------------------------
-- I valori degli enum: Postgres non toglie un valore, si ricrea il tipo. Indici parziali e CHECK
-- che nominano i valori si tolgono prima e si rimettono dopo, con il tipo nuovo.
-- -----------------------------------------------------------------------------
DROP INDEX "CareChargeLine_visits_key";
DROP INDEX "CareChargeLine_extra_visit_key";
DROP INDEX "CareChargeLine_one_time_key";
DROP INDEX "CareChargeLine_carried_out_key";
DROP INDEX "CareChargeLine_carried_in_key";

CREATE TYPE "CareChargeLineKind_new" AS ENUM ('VISITS', 'VISIT_DEBIT', 'VISIT_CREDIT', 'EXTRA_VISIT', 'ONE_TIME_SERVICE', 'CREDIT_CARRIED_IN', 'CREDIT_CARRIED_OUT', 'ADJUSTMENT');
ALTER TABLE "CareChargeLine"
  ALTER COLUMN "kind" TYPE "CareChargeLineKind_new" USING ("kind"::text::"CareChargeLineKind_new");
DROP TYPE "CareChargeLineKind";
ALTER TYPE "CareChargeLineKind_new" RENAME TO "CareChargeLineKind";

CREATE UNIQUE INDEX "CareChargeLine_visits_key" ON "CareChargeLine"("tenantId", "chargeId")
  WHERE "kind" = 'VISITS';
CREATE UNIQUE INDEX "CareChargeLine_extra_visit_key" ON "CareChargeLine"("tenantId", "visitId")
  WHERE "kind" = 'EXTRA_VISIT';
CREATE UNIQUE INDEX "CareChargeLine_one_time_key" ON "CareChargeLine"("tenantId", "subscriptionId", "serviceId")
  WHERE "kind" = 'ONE_TIME_SERVICE';
CREATE UNIQUE INDEX "CareChargeLine_carried_out_key" ON "CareChargeLine"("tenantId", "chargeId")
  WHERE "kind" = 'CREDIT_CARRIED_OUT';
CREATE UNIQUE INDEX "CareChargeLine_carried_in_key" ON "CareChargeLine"("tenantId", "sourceChargeId")
  WHERE "kind" = 'CREDIT_CARRIED_IN';

-- Le righe del cargo come prima dell'assistente (20261125100000_care_collections_adjustments).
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
  AND (("kind" IN ('VISIT_DEBIT', 'VISIT_CREDIT', 'EXTRA_VISIT')) = ("visitId" IS NOT NULL))
  AND (
    ("kind" = 'VISITS' AND "amountMinor" = "quantity" * "unitPriceMinor")
    OR ("kind" IN ('VISIT_DEBIT', 'EXTRA_VISIT', 'ONE_TIME_SERVICE', 'CREDIT_CARRIED_OUT')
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

CREATE TYPE "AiFeature_new" AS ENUM ('BOUQUET_PREVIEW', 'ROOM_PREVIEW', 'PHOTO_CUTOUT');
ALTER TABLE "AiJob"
  ALTER COLUMN "feature" TYPE "AiFeature_new" USING ("feature"::text::"AiFeature_new");
ALTER TABLE "AiCreditGrant"
  ALTER COLUMN "feature" TYPE "AiFeature_new" USING ("feature"::text::"AiFeature_new");
DROP TYPE "AiFeature";
ALTER TYPE "AiFeature_new" RENAME TO "AiFeature";

-- -----------------------------------------------------------------------------
-- 4. Le funzioni dei lavori di ogni giorno come prima dell'assistente
-- -----------------------------------------------------------------------------

-- Manutenzione: un contratto finito si guarda anche finché ha un ajuste in attesa, così entra nel
-- cargo finale (20261125100000_care_collections_adjustments).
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
          )
        )
      )
    ORDER BY s."chargedThrough" NULLS FIRST, s.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- Manutenzione: i contratti con foto delle visite da cancellare dallo storage (R2), 30 giorni dopo
-- la fine del contratto o subito se tolte (20261124183700_care_visit_work).
CREATE OR REPLACE FUNCTION app_care_photos_to_purge(retention_days integer, max_rows integer)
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
    SELECT p."tenantId", p."subscriptionId"
    FROM "CarePhoto" p
    JOIN "CustomerSubscription" s ON s."tenantId" = p."tenantId" AND s.id = p."subscriptionId"
    JOIN "Tenant" t ON t.id = p."tenantId"
    WHERE p."deletedAt" IS NULL
      AND t.status = 'ACTIVE'
      AND (
        p."removedAt" IS NOT NULL
        OR (
          s.status = 'ENDED'
          AND coalesce(
            s."endDate",
            ((s."endedAt" AT TIME ZONE 'UTC') AT TIME ZONE t.timezone)::date
          ) + retention_days <= (now() AT TIME ZONE t.timezone)::date
        )
      )
    GROUP BY p."tenantId", p."subscriptionId"
    ORDER BY min(coalesce(p."removedAt", s."endedAt", p."createdAt")), p."subscriptionId"
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
