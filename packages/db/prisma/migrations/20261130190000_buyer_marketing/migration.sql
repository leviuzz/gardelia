-- Marketplace M8-1 «Consenso, date speciali e codici online» (ADR-094, docs/MARKETPLACE_FLOWS.md §12).
--  - Il consenso alle promozioni con la sua fonte: la fioreria o il cliente nel negozio online.
--  - Le date speciali di chi compra («Mis fechas especiales», dati della persona con la RLS per
--    utente) e i loro promemoria; la data condivisa con la fioreria segnata nelle sue ricorrenze.
--  - Il codice personale di una promo usato in un ordine online: il legame sta sull'ordine, con la
--    fotografia del codice; lo stato del codice si deduce dall'ordine (annullato = codice libero),
--    così chi compra non scrive mai sui codici e la guardia di chi compra non cambia.


-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "marketingConsentSource" TEXT;

-- AlterTable
ALTER TABLE "CustomerOccasion" ADD COLUMN     "fromBuyerAt" TIMESTAMP(3);

-- AlterTable
ALTER TABLE "Order" ADD COLUMN     "promoCode" TEXT,
ADD COLUMN     "promoDiscountKind" "DiscountKind",
ADD COLUMN     "promoDiscountValue" INTEGER,
ADD COLUMN     "promoEmailId" UUID;

-- CreateTable
CREATE TABLE "BuyerOccasion" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "type" "OccasionType" NOT NULL,
    "label" TEXT,
    "personName" TEXT,
    "month" INTEGER NOT NULL,
    "day" INTEGER NOT NULL,
    "year" INTEGER,
    "remind" BOOLEAN NOT NULL DEFAULT true,
    "remindDaysBefore" INTEGER NOT NULL DEFAULT 7,
    "shopTenantId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BuyerOccasion_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "BuyerOccasionReminder" (
    "id" UUID NOT NULL,
    "userId" UUID NOT NULL,
    "occasionId" UUID NOT NULL,
    "occurrenceDate" DATE NOT NULL,
    "status" "PromoEmailStatus" NOT NULL DEFAULT 'SENDING',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BuyerOccasionReminder_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BuyerOccasion_userId_idx" ON "BuyerOccasion"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BuyerOccasion_userId_id_key" ON "BuyerOccasion"("userId", "id");

-- CreateIndex
CREATE INDEX "BuyerOccasionReminder_userId_idx" ON "BuyerOccasionReminder"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "BuyerOccasionReminder_occasionId_occurrenceDate_key" ON "BuyerOccasionReminder"("occasionId", "occurrenceDate");

-- CreateIndex
CREATE INDEX "Order_tenantId_promoEmailId_idx" ON "Order"("tenantId", "promoEmailId");

-- AddForeignKey
ALTER TABLE "BuyerOccasion" ADD CONSTRAINT "BuyerOccasion_userId_fkey" FOREIGN KEY ("userId") REFERENCES "BuyerProfile"("userId") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BuyerOccasion" ADD CONSTRAINT "BuyerOccasion_shopTenantId_fkey" FOREIGN KEY ("shopTenantId") REFERENCES "Tenant"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "BuyerOccasionReminder" ADD CONSTRAINT "BuyerOccasionReminder_userId_occasionId_fkey" FOREIGN KEY ("userId", "occasionId") REFERENCES "BuyerOccasion"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Order" ADD CONSTRAINT "Order_tenantId_promoEmailId_fkey" FOREIGN KEY ("tenantId", "promoEmailId") REFERENCES "OccasionPromoEmail"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;



-- =============================================================================
-- Sicurezza e integrità (non esprimibili in Prisma)
-- =============================================================================

-- La fonte del consenso: solo con il consenso acceso; vuota per i consensi di prima (registrati
-- dalla fioreria) e quando il consenso si toglie.
ALTER TABLE "Customer"
  ADD CONSTRAINT "Customer_marketingConsentSource_check" CHECK (
    "marketingConsentSource" IS NULL
    OR ("marketingConsent" AND "marketingConsentSource" IN ('SHOP', 'ONLINE'))
  );

-- Le date di chi compra: le regole delle ricorrenze della fioreria.
ALTER TABLE "BuyerOccasion"
  ADD CONSTRAINT "BuyerOccasion_values_check" CHECK (
    "month" BETWEEN 1 AND 12
    AND "day" BETWEEN 1 AND 31
    AND ("year" IS NULL OR "year" BETWEEN 1900 AND 2100)
    AND "remindDaysBefore" BETWEEN 0 AND 60
    AND ("type" <> 'CUSTOM' OR "label" IS NOT NULL)
    AND ("label" IS NULL OR char_length("label") BETWEEN 1 AND 80)
    AND ("personName" IS NULL OR char_length("personName") BETWEEN 1 AND 120)
  );

ALTER TABLE "BuyerOccasionReminder"
  ADD CONSTRAINT "BuyerOccasionReminder_values_check" CHECK (
    "attempts" BETWEEN 1 AND 3
    AND ("lastError" IS NULL OR char_length("lastError") <= 60)
    AND ("status" <> 'SENT' OR "sentAt" IS NOT NULL)
  );

SELECT app_enable_user_rls('"BuyerOccasion"');
SELECT app_enable_user_rls('"BuyerOccasionReminder"');

-- Il codice sull'ordine: la fotografia tutta o niente, i valori della promo (ADR-047), il legame
-- solo con la fotografia (eliminando la ricorrenza il legame si stacca e la fotografia resta).
ALTER TABLE "Order"
  ADD CONSTRAINT "Order_promoCode_check" CHECK (
    (
      "promoCode" IS NULL AND "promoDiscountKind" IS NULL AND "promoDiscountValue" IS NULL
      AND "promoEmailId" IS NULL
    )
    OR (
      "promoCode" ~ '^[2-9A-HJ-NP-Z]{6}$'
      AND "promoDiscountKind" IS NOT NULL
      AND "promoDiscountValue" > 0
      AND ("promoDiscountKind" <> 'PERCENT' OR "promoDiscountValue" <= 90)
    )
  );

-- Un codice in un solo ordine non annullato: annullare l'ordine lo libera (anche quando annulla chi
-- compra, che non tocca la riga del codice). Due invii insieme con lo stesso codice: ne passa uno.
CREATE UNIQUE INDEX "Order_promoEmailId_live_key"
  ON "Order" ("tenantId", "promoEmailId")
  WHERE "promoEmailId" IS NOT NULL AND "status" <> 'CANCELLED';

-- -----------------------------------------------------------------------------
-- Funzioni (l'utente SOLO dal contesto, mai da un parametro; solo il necessario)
-- -----------------------------------------------------------------------------

-- Le date con il promemoria acceso delle persone con l'email verificata, nei mesi guardati dal
-- lavoro di ogni giorno, a pagine (`p_after` = l'ultimo id della pagina prima). Con la fioreria
-- dell'ordine da cui è nata la data, se prende ancora ordini online («Pedir en …»). Il lavoro
-- calcola nel dominio quali sono da ricordare oggi e prende in carico ognuna nel contesto della
-- persona (RLS per utente).
CREATE FUNCTION app_buyer_occasion_candidates(p_months integer[], p_after uuid, p_max integer)
RETURNS TABLE (
  occasion_id uuid,
  user_id uuid,
  month integer,
  day integer,
  remind_days_before integer,
  shop_slug text,
  shop_name text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  IF p_months IS NULL OR p_max IS NULL OR p_max < 1 THEN
    RETURN;
  END IF;
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT b.id, b."userId", b.month, b.day, b."remindDaysBefore",
           CASE WHEN s."isPublished" AND s."ordersEnabled" THEN t.slug END,
           CASE WHEN s."isPublished" AND s."ordersEnabled" THEN t."displayName" END
    FROM "BuyerOccasion" b
    JOIN "User" u ON u.id = b."userId"
    LEFT JOIN "Tenant" t ON t.id = b."shopTenantId" AND t.status = 'ACTIVE'
    LEFT JOIN "OnlineStore" s ON s."tenantId" = t.id
    WHERE b.remind AND u."emailVerified" AND b.month = ANY (p_months)
      AND (p_after IS NULL OR b.id > p_after)
    ORDER BY b.id
    LIMIT least(p_max, 500);
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- «Promociones de tus florerías» in «Mi cuenta»: le fiorerie attive dove un cliente attivo con
-- l'email (verificata) della persona ha il consenso alle promozioni, con il giorno del consenso.
-- Mai i dati del cliente: solo la fioreria.
CREATE FUNCTION app_buyer_shop_consents()
RETURNS TABLE (
  tenant_id uuid,
  shop_slug text,
  shop_name text,
  consent_at timestamp
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  buyer uuid := app_current_user_id();
  buyer_email text;
BEGIN
  IF buyer IS NULL THEN
    RETURN;
  END IF;
  PERFORM set_config('app.bypass_rls', 'on', true);
  SELECT lower(u.email) INTO buyer_email FROM "User" u WHERE u.id = buyer AND u."emailVerified";
  IF buyer_email IS NOT NULL THEN
    RETURN QUERY
      SELECT t.id, t.slug, t."displayName", min(c."marketingConsentAt")
      FROM "Customer" c
      JOIN "Tenant" t ON t.id = c."tenantId"
      WHERE lower(c.email) = buyer_email AND c.status = 'ACTIVE' AND c."marketingConsent"
        AND t.status = 'ACTIVE'
      GROUP BY t.id, t.slug, t."displayName"
      ORDER BY t."displayName"
      LIMIT 100;
  END IF;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
