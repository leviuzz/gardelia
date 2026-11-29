-- Marketplace M6-2b «Date scelte a mano» (ADR-090, ADR-075): una frequenza in più, in cui le
-- visite sono le date scelte una per una (con la loro fascia), create subito.
--  - Impostazioni → Floral Care: la frequenza nuova fra quelle offerte (fino a 4).
--  - `CareContractDate`: le date della bozza di un contratto (una per giorno, con la fascia); non
--    tengono posti. «Conferma contratto» crea una visita per data; dopo, le visite sono la verità.
--  - `CareBookingRequest`: le date di una prenotazione dalla vetrina (fino a 12, in ordine), con la
--    fascia di ognuna nella stessa posizione di `slotIds`; con le date il prezzo al mese resta
--    vuoto (chi compra vede il totale delle date).
--  - Il lavoro di ogni giorno non estende i contratti a date (le visite ci sono già tutte).

-- AlterTable
ALTER TABLE "CareBookingRequest" ADD COLUMN     "customDates" DATE[] DEFAULT ARRAY[]::DATE[],
ALTER COLUMN "monthMinMinor" DROP NOT NULL,
ALTER COLUMN "monthMaxMinor" DROP NOT NULL;

-- CreateTable
CREATE TABLE "CareContractDate" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "slotId" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CareContractDate_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CareContractDate_tenantId_slotId_idx" ON "CareContractDate"("tenantId", "slotId");

-- CreateIndex
CREATE UNIQUE INDEX "CareContractDate_tenantId_id_key" ON "CareContractDate"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CareContractDate_tenantId_subscriptionId_date_key" ON "CareContractDate"("tenantId", "subscriptionId", "date");

-- AddForeignKey
ALTER TABLE "CareContractDate" ADD CONSTRAINT "CareContractDate_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareContractDate" ADD CONSTRAINT "CareContractDate_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CustomerSubscription"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareContractDate" ADD CONSTRAINT "CareContractDate_tenantId_slotId_fkey" FOREIGN KEY ("tenantId", "slotId") REFERENCES "CareSlot"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- -----------------------------------------------------------------------------
-- Valori (Prisma non li esprime nel diff)
-- -----------------------------------------------------------------------------

-- Le frequenze offerte: ora fino a 4 (con «Date scelte a mano»).
ALTER TABLE "CareSettings" DROP CONSTRAINT "CareSettings_rules_check";
ALTER TABLE "CareSettings" ADD CONSTRAINT "CareSettings_rules_check" CHECK (
  cardinality("frequencies") BETWEEN 1 AND 4
  AND ("maxDistanceKm" IS NULL OR "maxDistanceKm" BETWEEN 1 AND 100)
  AND "minNoticeHours" BETWEEN 0 AND 168
  AND ("termsText" IS NULL OR char_length("termsText") <= 4000)
);

-- Date in ordine crescente, senza giorni ripetuti né vuoti (per le date della prenotazione).
CREATE FUNCTION app_dates_increasing(dates date[])
RETURNS boolean
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
AS $$
  SELECT array_position(dates, NULL) IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM generate_subscripts(dates, 1) AS i
      WHERE i > array_lower(dates, 1) AND dates[i] <= dates[i - 1]
    );
$$;

ALTER TABLE "CareBookingRequest" ALTER COLUMN "customDates" SET NOT NULL;

-- I valori di sempre, senza le regole del calendario (che ora dipendono dalla frequenza).
ALTER TABLE "CareBookingRequest" DROP CONSTRAINT "CareBookingRequest_values_check";
ALTER TABLE "CareBookingRequest" ADD CONSTRAINT "CareBookingRequest_values_check" CHECK (
  "plantsSmall" BETWEEN 0 AND 500
  AND "plantsMedium" BETWEEN 0 AND 500
  AND "plantsLarge" BETWEEN 0 AND 500
  AND "plantsSmall" + "plantsMedium" + "plantsLarge" >= 1
  AND "visitFeeMinor" >= 0
  AND "careMinor" >= 0
  AND "travelSurchargeMinor" >= 0
  AND "perVisitMinor" = "visitFeeMinor" + "careMinor" + "travelSurchargeMinor"
  AND ("distanceMeters" IS NULL OR "distanceMeters" >= 0)
  AND ("termsText" IS NULL) = ("termsAcceptedAt" IS NULL)
  AND ("termsText" IS NULL OR char_length("termsText") BETWEEN 1 AND 4000)
);

-- Il calendario per frequenza: con le date scelte a mano da 1 a 12 date in ordine, ognuna con la
-- sua fascia, il primo giorno = la prima data e niente prezzo al mese; per le altre le fasce di
-- sempre (1, o 1–3 per la settimanale), nessuna data e il prezzo al mese da–a.
ALTER TABLE "CareBookingRequest" ADD CONSTRAINT "CareBookingRequest_schedule_check" CHECK (
  CASE WHEN "frequency" = 'CUSTOM' THEN
    cardinality("customDates") BETWEEN 1 AND 12
    AND cardinality("slotIds") = cardinality("customDates")
    AND app_dates_increasing("customDates")
    AND "startDate" = "customDates"[1]
    AND "monthMinMinor" IS NULL
    AND "monthMaxMinor" IS NULL
  ELSE
    cardinality("customDates") = 0
    AND cardinality("slotIds") BETWEEN 1 AND 3
    AND ("frequency" = 'WEEKLY' OR cardinality("slotIds") = 1)
    AND "monthMinMinor" IS NOT NULL
    AND "monthMaxMinor" IS NOT NULL
    AND "monthMinMinor" >= 0
    AND "monthMinMinor" <= "monthMaxMinor"
  END
);

-- -----------------------------------------------------------------------------
-- Tenancy: RLS (CLAUDE.md §4.1). Le date della bozza le legge e scrive solo la fioreria: il
-- portale vede le visite, chi compra la sua prenotazione (già nella guardia della richiesta).
-- -----------------------------------------------------------------------------

SELECT app_enable_tenant_rls('"CareContractDate"');

-- -----------------------------------------------------------------------------
-- Il lavoro di ogni giorno: i contratti a date hanno già tutte le visite, non si estendono
-- (altrimenti con `generatedUntil` vuoto sarebbero sempre in testa alla coda).
-- -----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION app_care_contracts_to_extend(horizon_days integer, max_rows integer)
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
      AND s.status = 'ACTIVE'
      AND t.status = 'ACTIVE'
      AND s.frequency IS DISTINCT FROM 'CUSTOM'
      AND (
        s."generatedUntil" IS NULL
        OR s."generatedUntil" < (now() AT TIME ZONE t.timezone)::date + horizon_days
      )
      AND (s."endDate" IS NULL OR s."generatedUntil" IS NULL OR s."generatedUntil" < s."endDate")
    ORDER BY s."generatedUntil" NULLS FIRST, s.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
