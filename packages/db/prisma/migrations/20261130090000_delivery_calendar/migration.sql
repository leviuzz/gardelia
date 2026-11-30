-- Marketplace M4-1 «Giorni e orari» (ADR-093): fasce per giorno della settimana, chiusure per data,
-- come consegna la fioreria, ora limite per gli ordini di oggi e giorni per accettare.

-- -----------------------------------------------------------------------------
-- Fasce per giorno della settimana
-- -----------------------------------------------------------------------------

-- 0 = domenica … 6 = sabato; le fasce di prima valgono tutti i giorni.
ALTER TABLE "DeliveryWindow"
  ADD COLUMN "weekdays" INTEGER[] NOT NULL DEFAULT ARRAY[0, 1, 2, 3, 4, 5, 6];

ALTER TABLE "DeliveryWindow"
  ADD CONSTRAINT "DeliveryWindow_weekdays_check"
    CHECK (
      cardinality("weekdays") BETWEEN 1 AND 7
      AND array_ndims("weekdays") = 1
      AND "weekdays" <@ ARRAY[0, 1, 2, 3, 4, 5, 6]
      AND array_position("weekdays", NULL) IS NULL
    );

-- -----------------------------------------------------------------------------
-- Chiusure per data (ferie, festivi)
-- -----------------------------------------------------------------------------

CREATE TABLE "DeliveryClosure" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "startDate" DATE NOT NULL,
    "endDate" DATE NOT NULL,
    "note" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "DeliveryClosure_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "DeliveryClosure_tenantId_endDate_idx" ON "DeliveryClosure"("tenantId", "endDate");
CREATE UNIQUE INDEX "DeliveryClosure_tenantId_id_key" ON "DeliveryClosure"("tenantId", "id");

ALTER TABLE "DeliveryClosure"
  ADD CONSTRAINT "DeliveryClosure_tenantId_fkey"
    FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Il primo e l'ultimo giorno compresi, al massimo 92 giorni; la nota senza spazi ai lati, 1–80.
ALTER TABLE "DeliveryClosure"
  ADD CONSTRAINT "DeliveryClosure_values_check"
    CHECK (
      "endDate" >= "startDate"
      AND "endDate" - "startDate" <= 91
      AND char_length("note") BETWEEN 1 AND 80
      AND "note" = btrim("note")
    );

SELECT app_enable_tenant_rls('"DeliveryClosure"');

-- -----------------------------------------------------------------------------
-- Come consegna la fioreria, ora limite di oggi, giorni per accettare
-- -----------------------------------------------------------------------------

ALTER TABLE "OnlineStore"
  ADD COLUMN "offersDelivery" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "offersPickup" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "sameDayCutoffMinutes" INTEGER,
  ADD COLUMN "acceptDays" INTEGER NOT NULL DEFAULT 3;

-- Le fiorerie che prendono già ordini per lo stesso giorno: l'ora limite proposta, le 14:00.
UPDATE "OnlineStore" SET "sameDayCutoffMinutes" = 840 WHERE "minLeadDays" = 0;

ALTER TABLE "OnlineStore"
  ADD CONSTRAINT "OnlineStore_fulfillment_check"
    CHECK ("offersDelivery" OR "offersPickup"),
  ADD CONSTRAINT "OnlineStore_sameDayCutoff_check"
    CHECK (
      ("sameDayCutoffMinutes" IS NULL OR "sameDayCutoffMinutes" BETWEEN 0 AND 1439)
      AND ("minLeadDays" > 0 OR "sameDayCutoffMinutes" IS NOT NULL)
    ),
  ADD CONSTRAINT "OnlineStore_acceptDays_check"
    CHECK ("acceptDays" BETWEEN 1 AND 3);

-- -----------------------------------------------------------------------------
-- Scadenza degli ordini online con i giorni della fioreria (la stessa regola del dominio,
-- `pendingOrderDeadline` con `OnlineStore.acceptDays`)
-- -----------------------------------------------------------------------------

-- La firma cambia (niente più `accept_days`): DROP + CREATE.
DROP FUNCTION app_pending_orders_to_expire(integer, integer);
DROP FUNCTION app_pending_orders_to_remind(integer, integer, integer);

-- Ordini online che nessuno ha accettato in tempo: i giorni per accettare della fioreria dopo
-- l'invio, l'ultima richiesta di conferma o l'ultima risposta di chi compra (la più recente), ma non
-- oltre la fine del giorno di consegna nel fuso della fioreria. Anche delle fiorerie sospese: chi
-- compra deve sapere che l'ordine non arriverà.
CREATE FUNCTION app_pending_orders_to_expire(max_rows integer)
RETURNS TABLE (tenant_id uuid, order_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT o."tenantId", o.id
    FROM "Order" o
    JOIN "Tenant" t ON t.id = o."tenantId"
    LEFT JOIN "OnlineStore" s ON s."tenantId" = o."tenantId"
    LEFT JOIN "OrderChangeRequest" c ON c."tenantId" = o."tenantId" AND c."orderId" = o.id
    WHERE o.status = 'PENDING_ACCEPTANCE'
      AND LEAST(
        GREATEST(o."createdAt", c."askedAt", c."answeredAt")
          + make_interval(days => coalesce(s."acceptDays", 3)),
        CASE WHEN o."scheduledDate" IS NULL THEN NULL
             ELSE ((o."scheduledDate" + 1)::timestamp AT TIME ZONE t.timezone) AT TIME ZONE 'UTC'
        END
      ) <= (now() AT TIME ZONE 'UTC')
    ORDER BY o."createdAt"
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- Il promemoria della scadenza: ordini online ancora da accettare di fiorerie attive, la cui
-- scadenza (con i giorni della fioreria) arriva entro `horizon_hours`, a cui non è ancora partito
-- un promemoria dopo l'inizio del conto. A chi va (fioreria o chi compra) lo decide il servizio.
CREATE FUNCTION app_pending_orders_to_remind(horizon_hours integer, max_rows integer)
RETURNS TABLE (tenant_id uuid, order_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  now_utc timestamp := now() AT TIME ZONE 'UTC';
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT d.tenant, d.id
    FROM (
      SELECT o."tenantId" AS tenant, o.id,
             GREATEST(o."createdAt", c."askedAt", c."answeredAt") AS clock_start,
             LEAST(
               GREATEST(o."createdAt", c."askedAt", c."answeredAt")
                 + make_interval(days => coalesce(s."acceptDays", 3)),
               CASE WHEN o."scheduledDate" IS NULL THEN NULL
                    ELSE ((o."scheduledDate" + 1)::timestamp AT TIME ZONE t.timezone)
                         AT TIME ZONE 'UTC'
               END
             ) AS deadline
      FROM "Order" o
      JOIN "Tenant" t ON t.id = o."tenantId"
      LEFT JOIN "OnlineStore" s ON s."tenantId" = o."tenantId"
      LEFT JOIN "OrderChangeRequest" c ON c."tenantId" = o."tenantId" AND c."orderId" = o.id
      WHERE o.status = 'PENDING_ACCEPTANCE' AND t.status = 'ACTIVE'
    ) d
    WHERE d.deadline > now_utc
      AND d.deadline <= now_utc + make_interval(hours => horizon_hours)
      AND NOT EXISTS (
        SELECT 1 FROM "OrderNotice" n
        WHERE n."tenantId" = d.tenant AND n."orderId" = d.id AND n.kind = 'EXPIRY_REMINDER'
          AND n."sentAt" >= d.clock_start
      )
    ORDER BY d.deadline, d.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- -----------------------------------------------------------------------------
-- Ricerca delle fiorerie con i modi, l'ora limite e le chiusure (le colonne cambiano: DROP + CREATE)
-- -----------------------------------------------------------------------------

DROP FUNCTION app_public_store_directory();

-- Stessa sicurezza di prima (solo fiorerie attive con la tienda pubblicata, bypass della RLS solo
-- dentro la funzione); in più come consegna, fino a che ora prende gli ordini per oggi e le
-- chiusure che toccano i prossimi 60 giorni (il dominio calcola il primo giorno).
CREATE FUNCTION app_public_store_directory()
RETURNS TABLE (
  slug text,
  name text,
  neighborhood text,
  city text,
  region text,
  latitude double precision,
  longitude double precision,
  coordinates_at timestamp,
  delivery_radius_km integer,
  logo_id uuid,
  online_items integer,
  orders_enabled boolean,
  min_lead_days integer,
  closed_weekdays integer[],
  timezone text,
  currency text,
  default_fee_minor integer,
  fee_tiers jsonb,
  occasions text[],
  offers_delivery boolean,
  offers_pickup boolean,
  same_day_cutoff_minutes integer,
  closures jsonb
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT t.slug, t."displayName", l.neighborhood, l.city, l.region,
           l.latitude, l.longitude, l."coordinatesAt", l."deliveryRadiusKm",
           s."logoId",
           (SELECT count(*)::integer FROM "CatalogItem" i
             WHERE i."tenantId" = t.id AND i."isOnline" AND i.status = 'ACTIVE'
               AND i.type IN ('BOUQUET', 'PLANT', 'CUT_FLOWER', 'ACCESSORY', 'CONTAINER')),
           s."ordersEnabled", s."minLeadDays", t."deliveryClosedWeekdays", t.timezone,
           t.currency::text, t."defaultDeliveryFeeMinor",
           (SELECT coalesce(
                     jsonb_agg(jsonb_build_object('maxMeters', f."maxMeters", 'feeMinor', f."feeMinor")
                               ORDER BY f."maxMeters"),
                     '[]'::jsonb)
              FROM "DeliveryFeeTier" f WHERE f."tenantId" = t.id),
           (SELECT coalesce(array_agg(DISTINCT o ORDER BY o), ARRAY[]::text[])
              FROM "CatalogItem" i, unnest(i."occasions") AS o
             WHERE i."tenantId" = t.id AND i."isOnline" AND i.status = 'ACTIVE'
               AND i.type IN ('BOUQUET', 'PLANT', 'CUT_FLOWER', 'ACCESSORY', 'CONTAINER')),
           s."offersDelivery", s."offersPickup", s."sameDayCutoffMinutes",
           -- Le chiusure dei prossimi 61 giorni (il fuso della fioreria: un giorno in più non nuoce).
           (SELECT coalesce(
                     jsonb_agg(jsonb_build_object('startDate', c."startDate", 'endDate', c."endDate")
                               ORDER BY c."startDate"),
                     '[]'::jsonb)
              FROM "DeliveryClosure" c
             WHERE c."tenantId" = t.id
               AND c."endDate" >= ((now() AT TIME ZONE t.timezone)::date - 1)
               AND c."startDate" <= ((now() AT TIME ZONE t.timezone)::date + 61))
    FROM "Tenant" t
    JOIN "OnlineStore" s ON s."tenantId" = t.id
    LEFT JOIN "Location" l ON l."tenantId" = t.id AND l."isPrimary"
    WHERE t.status = 'ACTIVE' AND s."isPublished"
    ORDER BY t."displayName";
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
