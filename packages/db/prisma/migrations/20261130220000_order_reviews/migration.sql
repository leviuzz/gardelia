-- Marketplace M8-2 (ADR-094): le opinioni di chi compra sugli ordini online, la prima risposta della
-- fioreria (per il tempo di risposta dei Report), l'email «¿Cómo te fue?» e le opinioni nella ricerca.

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "firstResponseAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "OrderReview" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "orderId" UUID NOT NULL,
    "buyerUserId" UUID,
    "rating" INTEGER NOT NULL,
    "comment" TEXT,
    "reply" TEXT,
    "repliedAt" TIMESTAMP(3),
    "repliedById" UUID,
    "reportReason" TEXT,
    "reportNote" TEXT,
    "reportedAt" TIMESTAMP(3),
    "reportedById" UUID,
    "status" TEXT NOT NULL DEFAULT 'VISIBLE',
    "moderatedAt" TIMESTAMP(3),
    "moderationNote" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "OrderReview_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "OrderReview_tenantId_status_createdAt_idx" ON "OrderReview"("tenantId", "status", "createdAt");

-- CreateIndex
CREATE INDEX "OrderReview_buyerUserId_idx" ON "OrderReview"("buyerUserId");

-- CreateIndex
CREATE UNIQUE INDEX "OrderReview_tenantId_id_key" ON "OrderReview"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "OrderReview_tenantId_orderId_key" ON "OrderReview"("tenantId", "orderId");

-- AddForeignKey
ALTER TABLE "OrderReview" ADD CONSTRAINT "OrderReview_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderReview" ADD CONSTRAINT "OrderReview_tenantId_orderId_fkey" FOREIGN KEY ("tenantId", "orderId") REFERENCES "Order"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OrderReview" ADD CONSTRAINT "OrderReview_buyerUserId_fkey" FOREIGN KEY ("buyerUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- =============================================================================
-- Sicurezza e integrità (non esprimibili in Prisma)
-- =============================================================================

-- Le stelle, il commento, la risposta, la segnalazione (una volta, con un motivo pronto; con
-- «Altro motivo» la nota) e la decisione di Gardelia: valori e coppie che vanno insieme.
ALTER TABLE "OrderReview"
  ADD CONSTRAINT "OrderReview_values_check" CHECK (
    "rating" BETWEEN 1 AND 5
    AND ("comment" IS NULL OR char_length("comment") BETWEEN 1 AND 500)
    AND ("reply" IS NULL OR char_length("reply") BETWEEN 1 AND 500)
    AND (("reply" IS NULL) = ("repliedAt" IS NULL))
    AND ("repliedById" IS NULL OR "reply" IS NOT NULL)
    AND (
      "reportReason" IS NULL
      OR "reportReason" IN ('OFFENSIVE', 'PERSONAL_DATA', 'NOT_ABOUT_ORDER', 'OTHER')
    )
    AND (("reportReason" IS NULL) = ("reportedAt" IS NULL))
    AND ("reportNote" IS NULL OR ("reportReason" IS NOT NULL AND char_length("reportNote") BETWEEN 1 AND 300))
    AND ("reportReason" IS DISTINCT FROM 'OTHER' OR "reportNote" IS NOT NULL)
    AND ("reportedById" IS NULL OR "reportReason" IS NOT NULL)
    AND "status" IN ('VISIBLE', 'HIDDEN')
    AND ("status" <> 'HIDDEN' OR "moderatedAt" IS NOT NULL)
    AND (
      "moderationNote" IS NULL
      OR ("moderatedAt" IS NOT NULL AND char_length("moderationNote") BETWEEN 1 AND 300)
    )
  );

-- Le opinioni visibili per la vetrina, la ricerca e i Report.
CREATE INDEX "OrderReview_visible_idx" ON "OrderReview" ("tenantId", "createdAt")
  WHERE "status" = 'VISIBLE';

SELECT app_enable_tenant_rls('"OrderReview"');
-- Chi compra la scrive e la cancella dal suo ordine: solo le righe di quell'ordine (ADR-088).
SELECT app_enable_buyer_order_guard('"OrderReview"', 'orderId');

-- L'email «¿Cómo te fue?» fra le email automatiche dell'ordine (`ORDER_NOTICE_KINDS`).
ALTER TABLE "OrderNotice" DROP CONSTRAINT "OrderNotice_kind_check";
ALTER TABLE "OrderNotice" ADD CONSTRAINT "OrderNotice_kind_check" CHECK (
  "kind" IN (
    'STEP_IN_PREPARATION',
    'STEP_READY_PICKUP',
    'STEP_OUT_FOR_DELIVERY',
    'STEP_DELIVERED',
    'EXPIRY_REMINDER',
    'MESSAGE_TO_BUYER',
    'MESSAGE_TO_SHOP',
    'REVIEW_ASK'
  )
);

-- La prima risposta della fioreria agli ordini online di prima: il primo passo fuori da «Da
-- accettare» fatto dalla squadra (non da chi compra né dal lavoro di ogni giorno), o la richiesta di
-- conferma dei cambi (M3-2; resta l'ultima, quindi è un limite superiore). Il servizio la scrive
-- da qui in poi.
UPDATE "Order" o
SET "firstResponseAt" = r.first_at
FROM (
  SELECT x."tenantId", x.id,
         LEAST(
           (SELECT min(e."createdAt") FROM "OrderStatusEvent" e
             WHERE e."tenantId" = x."tenantId" AND e."orderId" = x.id
               AND e."fromStatus" = 'PENDING_ACCEPTANCE'
               AND e."createdById" IS NOT NULL
               AND e."createdById" IS DISTINCT FROM x."buyerUserId"),
           (SELECT c."askedAt" FROM "OrderChangeRequest" c
             WHERE c."tenantId" = x."tenantId" AND c."orderId" = x.id)
         ) AS first_at
  FROM "Order" x
  WHERE x."placedOnline"
) r
WHERE o."tenantId" = r."tenantId" AND o.id = r.id AND r.first_at IS NOT NULL;

-- -----------------------------------------------------------------------------
-- Funzioni (stessa sicurezza delle altre: bypass della RLS solo dentro, solo il necessario)
-- -----------------------------------------------------------------------------

-- Il lavoro di ogni giorno: gli ordini online consegnati o ritirati fra 12 ore e 7 giorni fa, di
-- fiorerie attive, con chi compra, senza opinione e senza l'email già partita (la stessa regola del
-- dominio, `orderReviewAskDue`). Solo gli ID: il lavoro rilegge l'ordine nel contesto della fioreria.
CREATE FUNCTION app_orders_to_ask_review(max_rows integer)
RETURNS TABLE (tenant_id uuid, order_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  IF max_rows IS NULL OR max_rows < 1 THEN
    RETURN;
  END IF;
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT o."tenantId", o.id
    FROM "Order" o
    JOIN "Tenant" t ON t.id = o."tenantId"
    WHERE o."placedOnline" AND o."buyerUserId" IS NOT NULL
      AND o.status IN ('DELIVERED', 'PICKED_UP')
      AND t.status = 'ACTIVE'
      AND o."statusChangedAt" <= (now() AT TIME ZONE 'UTC') - interval '12 hours'
      AND o."statusChangedAt" >= (now() AT TIME ZONE 'UTC') - interval '7 days'
      AND NOT EXISTS (
        SELECT 1 FROM "OrderReview" r WHERE r."tenantId" = o."tenantId" AND r."orderId" = o.id
      )
      AND NOT EXISTS (
        SELECT 1 FROM "OrderNotice" n
        WHERE n."tenantId" = o."tenantId" AND n."orderId" = o.id AND n.kind = 'REVIEW_ASK'
      )
    ORDER BY o."statusChangedAt", o.id
    LIMIT least(max_rows, 500);
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- «Descargar mis datos»: le opinioni scritte dalla persona del contesto, in tutte le fiorerie.
CREATE FUNCTION app_buyer_order_reviews()
RETURNS TABLE (
  shop_name text,
  order_number integer,
  created_at timestamp,
  rating integer,
  comment text,
  reply text,
  status text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  person uuid := app_current_user_id();
BEGIN
  IF person IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT t."displayName", o.number, r."createdAt", r.rating, r.comment, r.reply, r.status
    FROM "OrderReview" r
    JOIN "Tenant" t ON t.id = r."tenantId"
    JOIN "Order" o ON o."tenantId" = r."tenantId" AND o.id = r."orderId"
    WHERE r."buyerUserId" = person
    ORDER BY r."createdAt", r.id
    LIMIT 5000;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- Ricerca delle fiorerie con le opinioni visibili (le colonne cambiano: DROP + CREATE). Stessa
-- sicurezza di prima; in più quante opinioni visibili e la somma delle stelle (il dominio mostra la
-- media dalla terza).
DROP FUNCTION app_public_store_directory();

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
  closures jsonb,
  review_count integer,
  review_rating_sum integer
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
               AND c."startDate" <= ((now() AT TIME ZONE t.timezone)::date + 61)),
           (SELECT count(*)::integer FROM "OrderReview" r
             WHERE r."tenantId" = t.id AND r.status = 'VISIBLE'),
           (SELECT coalesce(sum(r.rating), 0)::integer FROM "OrderReview" r
             WHERE r."tenantId" = t.id AND r.status = 'VISIBLE')
    FROM "Tenant" t
    JOIN "OnlineStore" s ON s."tenantId" = t.id
    LEFT JOIN "Location" l ON l."tenantId" = t.id AND l."isPrimary"
    WHERE t.status = 'ACTIVE' AND s."isPublished"
    ORDER BY t."displayName";
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
