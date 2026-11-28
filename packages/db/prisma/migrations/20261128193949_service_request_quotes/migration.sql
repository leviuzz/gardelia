-- Marketplace M5-2 «Dal preventivo all'ordine» (ADR-089): il preventivo legato alla richiesta
-- (al massimo uno aperto per richiesta), il «No, gracias» di chi compra e i messaggi sulla
-- richiesta, come quelli degli ordini (M3-1) ma senza domande «sì / no».
--  - Chi compra tocca la richiesta solo dall'ingresso unico `withBuyerRequest`: la guardia
--    `buyer_request_guard` vale anche sulle tabelle nuove e su `Quote` e `QuoteLine`, così legge e
--    accetta solo il preventivo della sua richiesta.
--  - Le foto dei messaggi si cancellano 30 giorni dopo la chiusura della richiesta, come quelle di
--    ispirazione; il testo resta.

-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "serviceRequestId" UUID;

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "quoteDeclineReason" TEXT,
ADD COLUMN     "quoteDeclinedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "ServiceRequestMessage" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "authorKind" "OrderMessageAuthor" NOT NULL,
    "authorUserId" UUID,
    "body" TEXT NOT NULL DEFAULT '',
    "photoKey" TEXT,
    "photoThumbKey" TEXT,
    "photoWidth" INTEGER,
    "photoHeight" INTEGER,
    "photoRemovedAt" TIMESTAMP(3),
    "photoDeletedAt" TIMESTAMP(3),
    "submitKey" UUID NOT NULL,
    "readByShopAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceRequestMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceRequestBuyerRead" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "readAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceRequestBuyerRead_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ServiceRequestNotice" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "kind" TEXT NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ServiceRequestNotice_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ServiceRequestMessage_tenantId_requestId_createdAt_idx" ON "ServiceRequestMessage"("tenantId", "requestId", "createdAt");

-- CreateIndex
CREATE INDEX "ServiceRequestMessage_authorUserId_idx" ON "ServiceRequestMessage"("authorUserId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequestMessage_tenantId_id_key" ON "ServiceRequestMessage"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequestMessage_tenantId_submitKey_key" ON "ServiceRequestMessage"("tenantId", "submitKey");

-- CreateIndex
CREATE INDEX "ServiceRequestBuyerRead_userId_idx" ON "ServiceRequestBuyerRead"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequestBuyerRead_tenantId_id_key" ON "ServiceRequestBuyerRead"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequestBuyerRead_tenantId_requestId_userId_key" ON "ServiceRequestBuyerRead"("tenantId", "requestId", "userId");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequestNotice_tenantId_id_key" ON "ServiceRequestNotice"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "ServiceRequestNotice_tenantId_requestId_kind_key" ON "ServiceRequestNotice"("tenantId", "requestId", "kind");

-- CreateIndex
CREATE INDEX "Quote_tenantId_serviceRequestId_idx" ON "Quote"("tenantId", "serviceRequestId");

-- AddForeignKey
ALTER TABLE "Quote" ADD CONSTRAINT "Quote_tenantId_serviceRequestId_fkey" FOREIGN KEY ("tenantId", "serviceRequestId") REFERENCES "ServiceRequest"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestMessage" ADD CONSTRAINT "ServiceRequestMessage_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestMessage" ADD CONSTRAINT "ServiceRequestMessage_tenantId_requestId_fkey" FOREIGN KEY ("tenantId", "requestId") REFERENCES "ServiceRequest"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestMessage" ADD CONSTRAINT "ServiceRequestMessage_authorUserId_fkey" FOREIGN KEY ("authorUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestBuyerRead" ADD CONSTRAINT "ServiceRequestBuyerRead_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestBuyerRead" ADD CONSTRAINT "ServiceRequestBuyerRead_tenantId_requestId_fkey" FOREIGN KEY ("tenantId", "requestId") REFERENCES "ServiceRequest"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestBuyerRead" ADD CONSTRAINT "ServiceRequestBuyerRead_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestNotice" ADD CONSTRAINT "ServiceRequestNotice_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ServiceRequestNotice" ADD CONSTRAINT "ServiceRequestNotice_tenantId_requestId_fkey" FOREIGN KEY ("tenantId", "requestId") REFERENCES "ServiceRequest"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- -----------------------------------------------------------------------------
-- Vincoli e indici
-- -----------------------------------------------------------------------------

-- Al massimo un preventivo aperto (bozza, inviato o accettato) per richiesta
-- (`OPEN_SERVICE_QUOTE_STATUSES` nel dominio): due clic su «Prepara preventivo» non ne fanno due.
CREATE UNIQUE INDEX "Quote_serviceRequest_open_key" ON "Quote"("tenantId", "serviceRequestId")
  WHERE "serviceRequestId" IS NOT NULL AND "status" IN ('DRAFT', 'SENT', 'ACCEPTED');

-- Il «no» di chi compra: la data c'è sempre con il motivo, e il motivo al massimo 300 caratteri.
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_quote_decline_check" CHECK (
  ("quoteDeclineReason" IS NULL OR "quoteDeclinedAt" IS NOT NULL)
  AND ("quoteDeclineReason" IS NULL OR char_length("quoteDeclineReason") BETWEEN 1 AND 300)
);

-- Testo o foto; il testo al massimo 2000 caratteri; "letto dalla fioreria" solo sui messaggi di chi
-- compra. La foto ha i due file (sotto la cartella della fioreria) e le misure, o niente; le chiavi
-- restano anche dopo la cancellazione dei file, così un messaggio di sola foto resta valido.
ALTER TABLE "ServiceRequestMessage" ADD CONSTRAINT "ServiceRequestMessage_values_check" CHECK (
  char_length("body") <= 2000
  AND ("body" <> '' OR "photoKey" IS NOT NULL)
  AND ("readByShopAt" IS NULL OR "authorKind" = 'BUYER')
  AND (("photoKey" IS NULL) = ("photoThumbKey" IS NULL))
  AND (("photoKey" IS NULL) = ("photoWidth" IS NULL))
  AND (("photoKey" IS NULL) = ("photoHeight" IS NULL))
  AND (
    "photoKey" IS NULL
    OR (
      "photoKey" LIKE 'tenants/' || "tenantId"::text || '/service-request-messages/%'
      AND "photoThumbKey" LIKE 'tenants/' || "tenantId"::text || '/service-request-messages/%'
      AND "photoWidth" > 0 AND "photoHeight" > 0
    )
  )
  AND ("photoRemovedAt" IS NULL OR "photoKey" IS NOT NULL)
  AND ("photoDeletedAt" IS NULL OR "photoKey" IS NOT NULL)
);

-- I messaggi di chi compra ancora da leggere: «Da gestire», le righe dell'elenco.
CREATE INDEX "ServiceRequestMessage_unread_idx" ON "ServiceRequestMessage"("tenantId", "requestId")
  WHERE "authorKind" = 'BUYER' AND "readByShopAt" IS NULL;

-- Le foto ancora da cancellare: il lavoro giornaliero.
CREATE INDEX "ServiceRequestMessage_photo_pending_idx" ON "ServiceRequestMessage"("tenantId", "requestId")
  WHERE "photoKey" IS NOT NULL AND "photoDeletedAt" IS NULL;

-- I tipi degli avvisi (`SERVICE_REQUEST_NOTICE_KINDS` nel dominio).
ALTER TABLE "ServiceRequestNotice" ADD CONSTRAINT "ServiceRequestNotice_kind_check" CHECK (
  "kind" IN ('MESSAGE_TO_BUYER', 'MESSAGE_TO_SHOP')
);

-- -----------------------------------------------------------------------------
-- RLS per fioreria e guardia di chi compra
-- -----------------------------------------------------------------------------

SELECT app_enable_tenant_rls('"ServiceRequestMessage"');
SELECT app_enable_tenant_rls('"ServiceRequestBuyerRead"');
SELECT app_enable_tenant_rls('"ServiceRequestNotice"');

SELECT app_enable_buyer_request_guard('"ServiceRequestMessage"', 'requestId');
SELECT app_enable_buyer_request_guard('"ServiceRequestBuyerRead"', 'requestId');
SELECT app_enable_buyer_request_guard('"ServiceRequestNotice"', 'requestId');
-- Il preventivo: con la guardia accesa, solo quello della richiesta (gli altri preventivi della
-- fioreria non esistono per chi compra).
SELECT app_enable_buyer_request_guard('"Quote"', 'serviceRequestId');

-- Le righe del preventivo non hanno la richiesta: passano dal loro preventivo (che a sua volta ha
-- la guardia).
DROP POLICY IF EXISTS buyer_request_guard ON "QuoteLine";
CREATE POLICY buyer_request_guard ON "QuoteLine" AS RESTRICTIVE FOR ALL
  USING (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "Quote" q
      WHERE q."tenantId" = "QuoteLine"."tenantId"
        AND q.id = "QuoteLine"."quoteId"
        AND q."serviceRequestId" = app_buyer_request_id()
    )
  )
  WITH CHECK (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "Quote" q
      WHERE q."tenantId" = "QuoteLine"."tenantId"
        AND q.id = "QuoteLine"."quoteId"
        AND q."serviceRequestId" = app_buyer_request_id()
    )
  );

-- -----------------------------------------------------------------------------
-- Funzioni per chi compra (l'utente SOLO dal contesto, mai da un parametro)
-- -----------------------------------------------------------------------------

-- «Mis solicitudes» con i messaggi nuovi della fioreria (dopo l'ultima lettura di chi compra).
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
  new_messages integer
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

-- «Descargar mis datos»: le richieste con il proprio «No, gracias», senza ID interni né foto.
DROP FUNCTION app_buyer_service_requests_export();

CREATE FUNCTION app_buyer_service_requests_export()
RETURNS TABLE (
  shop_name text,
  number integer,
  kind text,
  service_name text,
  status text,
  created_at timestamp,
  preferred_date date,
  city text,
  budget_minor integer,
  currency text,
  contact_phone text,
  message text,
  decline_reason text,
  quote_decline_reason text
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
    SELECT t."displayName", r.number, r.kind, s.name, r.status, r."createdAt", r."preferredDate",
           r.city, r."budgetMinor", r.currency::text, r."contactPhone", r.message, r."declineReason",
           r."quoteDeclineReason"
    FROM "ServiceRequest" r
    JOIN "Tenant" t ON t.id = r."tenantId"
    JOIN "StorefrontService" s ON s."tenantId" = r."tenantId" AND s.id = r."serviceId"
    WHERE r."buyerUserId" = person
    ORDER BY r."createdAt", r.id
    LIMIT 5000;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- «Descargar mis datos»: i messaggi scritti dalla persona sulle sue richieste, in tutte le
-- fiorerie (solo testo e se c'era una foto).
CREATE FUNCTION app_buyer_service_request_messages()
RETURNS TABLE (
  shop_name text,
  number integer,
  created_at timestamp,
  body text,
  has_photo boolean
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
    SELECT t."displayName", r.number, m."createdAt", m.body, m."photoKey" IS NOT NULL
    FROM "ServiceRequestMessage" m
    JOIN "ServiceRequest" r ON r."tenantId" = m."tenantId" AND r.id = m."requestId"
    JOIN "Tenant" t ON t.id = m."tenantId"
    WHERE m."authorUserId" = person AND m."authorKind" = 'BUYER'
    ORDER BY m."createdAt", m.id
    LIMIT 5000;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- -----------------------------------------------------------------------------
-- Lavoro giornaliero: le foto dei messaggi delle richieste chiuse da almeno `retention_days`
-- giorni (solo ID), con la stessa regola delle foto di ispirazione.
-- -----------------------------------------------------------------------------

CREATE FUNCTION app_service_request_message_photos_to_purge(retention_days integer, max_rows integer)
RETURNS TABLE (tenant_id uuid, message_id uuid)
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
    SELECT m."tenantId", m.id
    FROM "ServiceRequestMessage" m
    JOIN "ServiceRequest" r ON r."tenantId" = m."tenantId" AND r.id = m."requestId"
    WHERE m."photoKey" IS NOT NULL AND m."photoDeletedAt" IS NULL
      AND r.status IN ('DECLINED', 'CANCELLED', 'CLOSED')
      AND r."statusChangedAt" + make_interval(days => retention_days) <= now_utc
    ORDER BY m."createdAt", m.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
