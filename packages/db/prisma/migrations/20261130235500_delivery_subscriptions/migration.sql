-- Marketplace M7-1 «Fiori ogni settimana» (ADR-095): il piano della settimana nel preventivo, gli
-- abbonamenti di consegne (`CustomerSubscription` di tipo DELIVERY) con le loro voci e i salti, e
-- gli ordini nati dall'abbonamento (uno per consegna, anche annullato: mai doppio).
--  - RLS su ogni tabella nuova nella stessa migrazione (`app_enable_tenant_rls`);
--  - la guardia di chi compra (`buyer_request_guard`): con la richiesta nel contesto legge e tocca
--    solo l'abbonamento della sua richiesta (un contratto di Floral Care non ha la richiesta: resta
--    invisibile), le sue voci e i suoi salti, e il piano del preventivo della sua richiesta;
--  - le FK verso preventivo, richiesta, articoli, foto e abbonamento sono NO ACTION: la
--    cancellazione della fioreria (un DELETE con le cascate, `app_purge_tenant`) non si blocca;
--  - funzioni: le consegne del lavoro di ogni giorno (solo ID, fiorerie attive), «Mis pedidos» e
--    «Mis solicitudes» con l'abbonamento, l'opinione solo sulla prima consegna di un abbonamento,
--    l'abbonamento in «Descargar mis datos».

-- AlterTable
ALTER TABLE "CustomerSubscription" ADD COLUMN     "endMessage" TEXT,
ADD COLUMN     "endReason" TEXT,
ADD COLUMN     "fulfillmentMode" "FulfillmentMode",
ADD COLUMN     "perDeliveryDiscountMinor" INTEGER,
ADD COLUMN     "perDeliveryFeeMinor" INTEGER,
ADD COLUMN     "perDeliverySubtotalMinor" INTEGER,
ADD COLUMN     "perDeliveryTaxMinor" INTEGER,
ADD COLUMN     "perDeliveryTotalMinor" INTEGER,
ADD COLUMN     "quoteId" UUID,
ADD COLUMN     "serviceRequestId" UUID,
ADD COLUMN     "weekday" INTEGER,
ADD COLUMN     "windowEndMinutes" INTEGER,
ADD COLUMN     "windowStartMinutes" INTEGER;

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "subscriptionDate" DATE,
ADD COLUMN     "subscriptionId" UUID;

-- CreateTable
CREATE TABLE "QuoteWeeklyPlan" (
    "tenantId" UUID NOT NULL,
    "quoteId" UUID NOT NULL,
    "weekday" INTEGER NOT NULL,
    "windowStartMinutes" INTEGER,
    "windowEndMinutes" INTEGER,
    "startDate" DATE NOT NULL,
    "duration" TEXT NOT NULL,
    "fulfillmentMode" "FulfillmentMode" NOT NULL,
    "deliveryFeeMinor" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "QuoteWeeklyPlan_pkey" PRIMARY KEY ("tenantId","quoteId")
);

-- CreateTable
CREATE TABLE "CustomerSubscriptionLine" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "kind" "QuoteLineKind" NOT NULL DEFAULT 'CATALOG_ITEM',
    "catalogItemId" UUID,
    "bouquetConfigurationId" UUID,
    "description" TEXT NOT NULL,
    "quantity" INTEGER NOT NULL,
    "unitPriceMinor" INTEGER NOT NULL,
    "unitCostMinor" INTEGER,
    "lineTotalMinor" INTEGER NOT NULL,
    "snapshot" JSONB,
    "previewJobId" UUID,
    "bouquetPhotoId" UUID,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CustomerSubscriptionLine_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSubscriptionSkip" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "date" DATE NOT NULL,
    "reason" TEXT NOT NULL,
    "note" TEXT,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "undoneAt" TIMESTAMP(3),
    "undoneById" UUID,

    CONSTRAINT "CustomerSubscriptionSkip_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CustomerSubscriptionLine_tenantId_subscriptionId_idx" ON "CustomerSubscriptionLine"("tenantId", "subscriptionId");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionLine_tenantId_catalogItemId_idx" ON "CustomerSubscriptionLine"("tenantId", "catalogItemId");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionLine_tenantId_bouquetConfigurationId_idx" ON "CustomerSubscriptionLine"("tenantId", "bouquetConfigurationId");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionLine_tenantId_previewJobId_idx" ON "CustomerSubscriptionLine"("tenantId", "previewJobId");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionLine_tenantId_bouquetPhotoId_idx" ON "CustomerSubscriptionLine"("tenantId", "bouquetPhotoId");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionSkip_tenantId_subscriptionId_date_idx" ON "CustomerSubscriptionSkip"("tenantId", "subscriptionId", "date");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionSkip_createdById_idx" ON "CustomerSubscriptionSkip"("createdById");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionSkip_undoneById_idx" ON "CustomerSubscriptionSkip"("undoneById");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerSubscription_tenantId_quoteId_key" ON "CustomerSubscription"("tenantId", "quoteId");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerSubscription_tenantId_serviceRequestId_key" ON "CustomerSubscription"("tenantId", "serviceRequestId");

-- CreateIndex
CREATE UNIQUE INDEX "Order_tenantId_subscriptionId_subscriptionDate_key" ON "Order"("tenantId", "subscriptionId", "subscriptionDate");

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CustomerSubscription"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscription" ADD CONSTRAINT "CustomerSubscription_tenantId_quoteId_fkey" FOREIGN KEY ("tenantId", "quoteId") REFERENCES "Quote"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscription" ADD CONSTRAINT "CustomerSubscription_tenantId_serviceRequestId_fkey" FOREIGN KEY ("tenantId", "serviceRequestId") REFERENCES "ServiceRequest"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteWeeklyPlan" ADD CONSTRAINT "QuoteWeeklyPlan_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "QuoteWeeklyPlan" ADD CONSTRAINT "QuoteWeeklyPlan_tenantId_quoteId_fkey" FOREIGN KEY ("tenantId", "quoteId") REFERENCES "Quote"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionLine" ADD CONSTRAINT "CustomerSubscriptionLine_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionLine" ADD CONSTRAINT "CustomerSubscriptionLine_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CustomerSubscription"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionLine" ADD CONSTRAINT "CustomerSubscriptionLine_tenantId_catalogItemId_fkey" FOREIGN KEY ("tenantId", "catalogItemId") REFERENCES "CatalogItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionLine" ADD CONSTRAINT "CustomerSubscriptionLine_tenantId_bouquetConfigurationId_fkey" FOREIGN KEY ("tenantId", "bouquetConfigurationId") REFERENCES "BouquetConfiguration"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionLine" ADD CONSTRAINT "CustomerSubscriptionLine_tenantId_previewJobId_fkey" FOREIGN KEY ("tenantId", "previewJobId") REFERENCES "AiJob"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionLine" ADD CONSTRAINT "CustomerSubscriptionLine_tenantId_bouquetPhotoId_fkey" FOREIGN KEY ("tenantId", "bouquetPhotoId") REFERENCES "BouquetPhoto"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionSkip" ADD CONSTRAINT "CustomerSubscriptionSkip_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionSkip" ADD CONSTRAINT "CustomerSubscriptionSkip_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CustomerSubscription"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionSkip" ADD CONSTRAINT "CustomerSubscriptionSkip_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionSkip" ADD CONSTRAINT "CustomerSubscriptionSkip_undoneById_fkey" FOREIGN KEY ("undoneById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- -----------------------------------------------------------------------------
-- Vincoli (Prisma non li scrive)
-- -----------------------------------------------------------------------------

-- Il piano: giorno, fascia intera o nessuna, durata conosciuta, costo solo per la consegna.
ALTER TABLE "QuoteWeeklyPlan"
  ADD CONSTRAINT "QuoteWeeklyPlan_values_check" CHECK (
    "weekday" BETWEEN 0 AND 6
    AND ("windowStartMinutes" IS NULL) = ("windowEndMinutes" IS NULL)
    AND (
      "windowStartMinutes" IS NULL
      OR ("windowStartMinutes" >= 0 AND "windowStartMinutes" < "windowEndMinutes"
          AND "windowEndMinutes" <= 1440)
    )
    AND "duration" IN ('ONE_MONTH', 'THREE_MONTHS', 'SIX_MONTHS', 'OPEN')
    AND "deliveryFeeMinor" BETWEEN 0 AND 1000000000
    AND ("fulfillmentMode" = 'DELIVERY' OR "deliveryFeeMinor" = 0)
  );

-- Un abbonamento di consegne ha giorno, modo e prezzo di ogni consegna (coerente come un ordine),
-- l'indirizzo solo per la consegna, niente frequenza di Floral Care, mai bozza; finito, dice perché.
-- Un contratto di Floral Care non ha niente di tutto questo. Il `coalesce`: un CHECK che vale NULL
-- passa, e un valore mancante (giorno, prezzi) deve invece fermare la riga.
ALTER TABLE "CustomerSubscription"
  ADD CONSTRAINT "CustomerSubscription_delivery_check" CHECK (coalesce(
    CASE WHEN kind = 'DELIVERY' THEN
      "weekday" BETWEEN 0 AND 6
      AND "fulfillmentMode" IS NOT NULL
      AND ("windowStartMinutes" IS NULL) = ("windowEndMinutes" IS NULL)
      AND (
        "windowStartMinutes" IS NULL
        OR ("windowStartMinutes" >= 0 AND "windowStartMinutes" < "windowEndMinutes"
            AND "windowEndMinutes" <= 1440)
      )
      AND "perDeliverySubtotalMinor" BETWEEN 0 AND 1000000000
      AND "perDeliveryDiscountMinor" BETWEEN 0 AND "perDeliverySubtotalMinor"
      AND "perDeliveryFeeMinor" BETWEEN 0 AND 1000000000
      AND "perDeliveryTaxMinor" BETWEEN 0 AND 1000000000
      AND "perDeliveryTotalMinor" = "perDeliverySubtotalMinor" - "perDeliveryDiscountMinor"
        + "perDeliveryFeeMinor" + "perDeliveryTaxMinor"
      AND ("fulfillmentMode" = 'DELIVERY') = ("customerAddressId" IS NOT NULL)
      AND ("fulfillmentMode" = 'DELIVERY' OR "perDeliveryFeeMinor" = 0)
      AND "frequency" IS NULL
      AND status <> 'DRAFT'
      AND (status = 'ENDED') = ("endReason" IS NOT NULL)
      AND ("endReason" IS NULL OR "endReason" IN ('TERM', 'BUYER', 'SHOP', 'ACCOUNT_DELETED'))
      AND (
        "endMessage" IS NULL
        OR ("endReason" = 'SHOP' AND char_length("endMessage") BETWEEN 1 AND 500
            AND "endMessage" = btrim("endMessage"))
      )
    ELSE
      "quoteId" IS NULL AND "serviceRequestId" IS NULL AND "weekday" IS NULL
      AND "windowStartMinutes" IS NULL AND "windowEndMinutes" IS NULL AND "fulfillmentMode" IS NULL
      AND "perDeliverySubtotalMinor" IS NULL AND "perDeliveryDiscountMinor" IS NULL
      AND "perDeliveryFeeMinor" IS NULL AND "perDeliveryTaxMinor" IS NULL
      AND "perDeliveryTotalMinor" IS NULL AND "endReason" IS NULL AND "endMessage" IS NULL
    END,
    false
  ));

-- Le voci di una consegna: le stesse regole delle righe dei preventivi e degli ordini.
ALTER TABLE "CustomerSubscriptionLine"
  ADD CONSTRAINT "CustomerSubscriptionLine_kind_item_check" CHECK (
    (kind = 'CATALOG_ITEM' AND "catalogItemId" IS NOT NULL AND "bouquetConfigurationId" IS NULL)
    OR (kind = 'CUSTOM' AND "catalogItemId" IS NULL AND "bouquetConfigurationId" IS NULL)
    OR (kind = 'BUILDER' AND "catalogItemId" IS NULL AND "bouquetConfigurationId" IS NOT NULL)
  ),
  ADD CONSTRAINT "CustomerSubscriptionLine_builder_check" CHECK (
    ("previewJobId" IS NULL OR kind = 'BUILDER') AND ("bouquetPhotoId" IS NULL OR kind = 'BUILDER')
  ),
  ADD CONSTRAINT "CustomerSubscriptionLine_values_check" CHECK (
    quantity > 0 AND "unitPriceMinor" >= 0 AND "lineTotalMinor" = quantity * "unitPriceMinor"
  );

-- I salti: chi, la nota solo della fioreria, l'annullamento con chi l'ha fatto.
ALTER TABLE "CustomerSubscriptionSkip"
  ADD CONSTRAINT "CustomerSubscriptionSkip_values_check" CHECK (
    reason IN ('BUYER', 'SHOP', 'CLOSED')
    AND (
      note IS NULL
      OR (reason = 'SHOP' AND char_length(note) BETWEEN 1 AND 200 AND note = btrim(note))
    )
    AND ("undoneById" IS NULL OR "undoneAt" IS NOT NULL)
    AND (reason <> 'CLOSED' OR "createdById" IS NULL)
  );

-- Un salto valido per giorno; quelli annullati restano per la storia.
CREATE UNIQUE INDEX "CustomerSubscriptionSkip_valid_key"
  ON "CustomerSubscriptionSkip" ("tenantId", "subscriptionId", "date")
  WHERE "undoneAt" IS NULL;

-- L'ordine di una consegna: abbonamento e giorno insieme, mai con un preventivo.
ALTER TABLE "Order"
  ADD CONSTRAINT "Order_subscription_check" CHECK (
    ("subscriptionId" IS NULL) = ("subscriptionDate" IS NULL)
    AND ("subscriptionId" IS NULL OR "quoteId" IS NULL)
  );

-- -----------------------------------------------------------------------------
-- RLS e guardia di chi compra
-- -----------------------------------------------------------------------------

SELECT app_enable_tenant_rls('"QuoteWeeklyPlan"');
SELECT app_enable_tenant_rls('"CustomerSubscriptionLine"');
SELECT app_enable_tenant_rls('"CustomerSubscriptionSkip"');

-- L'abbonamento: con la guardia accesa, solo quello della richiesta.
SELECT app_enable_buyer_request_guard('"CustomerSubscription"', 'serviceRequestId');

-- Il piano, le voci e i salti non hanno la richiesta: passano dal preventivo o dall'abbonamento
-- (che a loro volta hanno la guardia), come le righe dei preventivi (M5-2).
DROP POLICY IF EXISTS buyer_request_guard ON "QuoteWeeklyPlan";
CREATE POLICY buyer_request_guard ON "QuoteWeeklyPlan" AS RESTRICTIVE FOR ALL
  USING (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "Quote" q
      WHERE q."tenantId" = "QuoteWeeklyPlan"."tenantId"
        AND q.id = "QuoteWeeklyPlan"."quoteId"
        AND q."serviceRequestId" = app_buyer_request_id()
    )
  )
  WITH CHECK (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "Quote" q
      WHERE q."tenantId" = "QuoteWeeklyPlan"."tenantId"
        AND q.id = "QuoteWeeklyPlan"."quoteId"
        AND q."serviceRequestId" = app_buyer_request_id()
    )
  );

DROP POLICY IF EXISTS buyer_request_guard ON "CustomerSubscriptionLine";
CREATE POLICY buyer_request_guard ON "CustomerSubscriptionLine" AS RESTRICTIVE FOR ALL
  USING (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "CustomerSubscription" s
      WHERE s."tenantId" = "CustomerSubscriptionLine"."tenantId"
        AND s.id = "CustomerSubscriptionLine"."subscriptionId"
        AND s."serviceRequestId" = app_buyer_request_id()
    )
  )
  WITH CHECK (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "CustomerSubscription" s
      WHERE s."tenantId" = "CustomerSubscriptionLine"."tenantId"
        AND s.id = "CustomerSubscriptionLine"."subscriptionId"
        AND s."serviceRequestId" = app_buyer_request_id()
    )
  );

DROP POLICY IF EXISTS buyer_request_guard ON "CustomerSubscriptionSkip";
CREATE POLICY buyer_request_guard ON "CustomerSubscriptionSkip" AS RESTRICTIVE FOR ALL
  USING (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "CustomerSubscription" s
      WHERE s."tenantId" = "CustomerSubscriptionSkip"."tenantId"
        AND s.id = "CustomerSubscriptionSkip"."subscriptionId"
        AND s."serviceRequestId" = app_buyer_request_id()
    )
  )
  WITH CHECK (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "CustomerSubscription" s
      WHERE s."tenantId" = "CustomerSubscriptionSkip"."tenantId"
        AND s.id = "CustomerSubscriptionSkip"."subscriptionId"
        AND s."serviceRequestId" = app_buyer_request_id()
    )
  );

-- -----------------------------------------------------------------------------
-- Funzioni
-- -----------------------------------------------------------------------------

-- Il lavoro di ogni giorno: gli abbonamenti di consegne attivi, nelle fiorerie attive, con una
-- consegna da oggi a 2 giorni (nel fuso della fioreria) senza ordine né salto valido, o con
-- l'ultimo giorno passato (da chiudere). Solo gli ID: il lavoro rilegge tutto nel contesto della
-- fioreria. Ogni settimana (il giorno della settimana; «ogni N settimane» non c'è ancora).
CREATE FUNCTION app_delivery_subscriptions_due(max_rows integer)
RETURNS TABLE (tenant_id uuid, subscription_id uuid)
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
    SELECT s."tenantId", s.id
    FROM "CustomerSubscription" s
    JOIN "Tenant" t ON t.id = s."tenantId"
    WHERE s.kind = 'DELIVERY' AND s.status = 'ACTIVE' AND t.status = 'ACTIVE'
      AND (
        (s."endDate" IS NOT NULL AND s."endDate" < (now() AT TIME ZONE t.timezone)::date)
        OR EXISTS (
          SELECT 1
          FROM generate_series(0, 2) AS g(n)
          CROSS JOIN LATERAL (
            SELECT ((now() AT TIME ZONE t.timezone)::date + g.n) AS day
          ) d
          WHERE extract(dow FROM d.day) = s.weekday
            AND d.day >= s."startDate"
            AND (s."endDate" IS NULL OR d.day <= s."endDate")
            AND NOT EXISTS (
              SELECT 1 FROM "Order" o
              WHERE o."tenantId" = s."tenantId" AND o."subscriptionId" = s.id
                AND o."subscriptionDate" = d.day
            )
            AND NOT EXISTS (
              SELECT 1 FROM "CustomerSubscriptionSkip" k
              WHERE k."tenantId" = s."tenantId" AND k."subscriptionId" = s.id
                AND k.date = d.day AND k."undoneAt" IS NULL
            )
        )
      )
    ORDER BY s."tenantId", s.id
    LIMIT least(max_rows, 500);
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- «Mis pedidos»: in più il segno «Flores cada semana»; un ordine di un abbonamento non offre
-- «Pedir de nuevo» (lo rifà l'abbonamento). Il resto come 20261130234500_buyer_orders_reorder_rule.
DROP FUNCTION app_buyer_orders();

CREATE FUNCTION app_buyer_orders()
RETURNS TABLE (
  order_id uuid,
  tenant_id uuid,
  shop_slug text,
  shop_name text,
  shop_active boolean,
  number integer,
  status text,
  fulfillment_mode text,
  scheduled_date date,
  total_minor integer,
  currency text,
  created_at timestamp,
  link_id uuid,
  new_messages integer,
  changes_to_confirm boolean,
  can_reorder boolean,
  from_subscription boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  buyer uuid := app_current_user_id();
BEGIN
  IF buyer IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT o.id, o."tenantId", t.slug, t."displayName", t.status = 'ACTIVE', o.number,
           o.status::text, o."fulfillmentMode"::text, o."scheduledDate", o."totalMinor",
           o.currency::text, o."createdAt",
           (SELECT l.id FROM "PublicLink" l
             WHERE l."tenantId" = o."tenantId" AND l."orderId" = o.id AND l.kind = 'ORDER'
               AND l."revokedAt" IS NULL AND l."expiresAt" > (now() AT TIME ZONE 'UTC')
             ORDER BY l."createdAt" DESC LIMIT 1),
           (SELECT count(*)::integer FROM "OrderMessage" m
             WHERE m."tenantId" = o."tenantId" AND m."orderId" = o.id AND m."authorKind" = 'SHOP'
               AND m."createdAt" > coalesce(
                 (SELECT r."readAt" FROM "OrderBuyerRead" r
                   WHERE r."tenantId" = o."tenantId" AND r."orderId" = o.id AND r."userId" = buyer),
                 '-infinity'::timestamp
               )),
           (o.status = 'PENDING_ACCEPTANCE' AND EXISTS (
             SELECT 1 FROM "OrderChangeRequest" c
             WHERE c."tenantId" = o."tenantId" AND c."orderId" = o.id AND c.status = 'ASKED'
           )),
           (o."subscriptionId" IS NULL
             AND o.status IN ('DELIVERED', 'PICKED_UP', 'CANCELLED') AND t.status = 'ACTIVE'
             AND EXISTS (
               SELECT 1 FROM "OnlineStore" s
               WHERE s."tenantId" = o."tenantId" AND s."isPublished" AND s."ordersEnabled"
                 AND (
                   EXISTS (
                     SELECT 1 FROM "OrderLine" l
                     WHERE l."tenantId" = o."tenantId" AND l."orderId" = o.id
                       AND l.kind = 'CATALOG_ITEM' AND l."catalogItemId" IS NOT NULL
                   )
                   OR (s."designerEnabled" AND EXISTS (
                     SELECT 1 FROM "OrderLine" l
                     WHERE l."tenantId" = o."tenantId" AND l."orderId" = o.id
                       AND l.kind = 'BUILDER'
                       AND l.snapshot -> 'builder' ->> 'origin' = 'STOREFRONT'
                       AND jsonb_typeof(l.snapshot -> 'components') = 'array'
                   ))
                 )
             )),
           o."subscriptionId" IS NOT NULL
    FROM "Order" o
    JOIN "Tenant" t ON t.id = o."tenantId"
    WHERE o."buyerUserId" = buyer
    ORDER BY o."createdAt" DESC
    LIMIT 100;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- «Mis solicitudes»: in più lo stato dell'abbonamento nato dalla richiesta («Suscripción activa»,
-- «terminada»). Il resto come 20261128193949_service_request_quotes.
DROP FUNCTION app_buyer_service_requests();

CREATE FUNCTION app_buyer_service_requests()
RETURNS TABLE (
  request_id uuid,
  tenant_id uuid,
  shop_slug text,
  shop_name text,
  shop_active boolean,
  number integer,
  kind text,
  service_name text,
  status text,
  preferred_date date,
  created_at timestamp,
  new_messages integer,
  subscription_status text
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
    SELECT r.id, r."tenantId", t.slug, t."displayName", t.status = 'ACTIVE', r.number, r.kind,
           s.name, r.status, r."preferredDate", r."createdAt",
           (
             SELECT count(*)::integer
             FROM "ServiceRequestMessage" m
             LEFT JOIN "ServiceRequestBuyerRead" br
               ON br."tenantId" = m."tenantId" AND br."requestId" = m."requestId"
              AND br."userId" = person
             WHERE m."tenantId" = r."tenantId" AND m."requestId" = r.id
               AND m."authorKind" = 'SHOP'
               AND (br."readAt" IS NULL OR m."createdAt" > br."readAt")
           ),
           (
             SELECT cs.status::text FROM "CustomerSubscription" cs
             WHERE cs."tenantId" = r."tenantId" AND cs."serviceRequestId" = r.id
               AND cs.kind = 'DELIVERY'
           )
    FROM "ServiceRequest" r
    JOIN "Tenant" t ON t.id = r."tenantId"
    JOIN "StorefrontService" s ON s."tenantId" = r."tenantId" AND s.id = r."serviceId"
    WHERE r."buyerUserId" = person
    ORDER BY r."createdAt" DESC, r.id DESC
    LIMIT 100;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- «¿Cómo te fue?»: di un abbonamento solo la prima consegna (o ritiro), e mai se un altro ordine
-- dello stesso abbonamento ha già l'opinione. Il resto come 20261130220000_order_reviews.
CREATE OR REPLACE FUNCTION app_orders_to_ask_review(max_rows integer)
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
      AND (
        o."subscriptionId" IS NULL
        OR NOT EXISTS (
          SELECT 1 FROM "Order" p
          WHERE p."tenantId" = o."tenantId" AND p."subscriptionId" = o."subscriptionId"
            AND p.id <> o.id
            AND (
              (p.status IN ('DELIVERED', 'PICKED_UP') AND p."subscriptionDate" < o."subscriptionDate")
              OR EXISTS (
                SELECT 1 FROM "OrderReview" pr
                WHERE pr."tenantId" = p."tenantId" AND pr."orderId" = p.id
              )
            )
        )
      )
    ORDER BY o."statusChangedAt", o.id
    LIMIT least(max_rows, 500);
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- «Descargar mis datos»: gli abbonamenti nati dalle richieste della persona, in tutte le fiorerie,
-- con le consegne che ha saltato lei. Mai l'indirizzo (è nel conto e nella rubrica della fioreria).
CREATE FUNCTION app_buyer_delivery_subscriptions()
RETURNS TABLE (
  shop_name text,
  number integer,
  request_number integer,
  status text,
  weekday integer,
  window_start_minutes integer,
  window_end_minutes integer,
  fulfillment_mode text,
  start_date date,
  end_date date,
  per_delivery_total_minor integer,
  currency text,
  end_reason text,
  created_at timestamp,
  skipped_dates date[]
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
    SELECT t."displayName", s.number, r.number, s.status::text, s.weekday,
           s."windowStartMinutes", s."windowEndMinutes", s."fulfillmentMode"::text,
           s."startDate", s."endDate", s."perDeliveryTotalMinor", s.currency::text,
           s."endReason", s."createdAt",
           ARRAY(
             SELECT k.date FROM "CustomerSubscriptionSkip" k
             WHERE k."tenantId" = s."tenantId" AND k."subscriptionId" = s.id
               AND k.reason = 'BUYER' AND k."undoneAt" IS NULL
             ORDER BY k.date
           )
    FROM "CustomerSubscription" s
    JOIN "ServiceRequest" r ON r."tenantId" = s."tenantId" AND r.id = s."serviceRequestId"
    JOIN "Tenant" t ON t.id = s."tenantId"
    WHERE s.kind = 'DELIVERY' AND r."buyerUserId" = person
    ORDER BY s."createdAt" DESC, s.id DESC
    LIMIT 200;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
