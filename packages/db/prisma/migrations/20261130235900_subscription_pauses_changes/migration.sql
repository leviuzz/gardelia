-- Marketplace M7-2 «Cambi, pausa e numeri» (ADR-095): le pause degli abbonamenti di consegne e i
-- cambi che la fioreria propone.
--  - RLS sulle due tabelle nella stessa migrazione (`app_enable_tenant_rls`);
--  - la guardia di chi compra (`buyer_request_guard`) tramite l'abbonamento, come voci e salti: con
--    la richiesta nel contesto legge e tocca solo le pause e i cambi dell'abbonamento della sua
--    richiesta (mette e riprende la pausa, risponde al cambio);
--  - CHECK su valori e coppie; un cambio in attesa per abbonamento (indice unico parziale);
--  - «Descargar mis datos» con le pause e i cambi dei propri abbonamenti (con la propria risposta).

-- CreateTable
CREATE TABLE "CustomerSubscriptionPause" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "startDate" DATE NOT NULL,
    "resumeDate" DATE,
    "createdByKind" TEXT NOT NULL,
    "createdById" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),
    "endedByKind" TEXT,
    "endedById" UUID,

    CONSTRAINT "CustomerSubscriptionPause_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "CustomerSubscriptionChange" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "fromVersion" INTEGER NOT NULL,
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    "message" TEXT,
    "sentById" UUID,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "answeredByUserId" UUID,
    "declineReason" TEXT,
    "handledAt" TIMESTAMP(3),
    "handledById" UUID,
    "appliedAt" TIMESTAMP(3),
    "effectiveFrom" DATE,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CustomerSubscriptionChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CustomerSubscriptionPause_tenantId_subscriptionId_startDate_idx" ON "CustomerSubscriptionPause"("tenantId", "subscriptionId", "startDate");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionPause_createdById_idx" ON "CustomerSubscriptionPause"("createdById");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionPause_endedById_idx" ON "CustomerSubscriptionPause"("endedById");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionChange_tenantId_subscriptionId_idx" ON "CustomerSubscriptionChange"("tenantId", "subscriptionId");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionChange_tenantId_status_idx" ON "CustomerSubscriptionChange"("tenantId", "status");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionChange_sentById_idx" ON "CustomerSubscriptionChange"("sentById");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionChange_answeredByUserId_idx" ON "CustomerSubscriptionChange"("answeredByUserId");

-- CreateIndex
CREATE INDEX "CustomerSubscriptionChange_handledById_idx" ON "CustomerSubscriptionChange"("handledById");

-- CreateIndex
CREATE UNIQUE INDEX "CustomerSubscriptionChange_tenantId_id_key" ON "CustomerSubscriptionChange"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionPause" ADD CONSTRAINT "CustomerSubscriptionPause_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionPause" ADD CONSTRAINT "CustomerSubscriptionPause_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CustomerSubscription"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionPause" ADD CONSTRAINT "CustomerSubscriptionPause_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionPause" ADD CONSTRAINT "CustomerSubscriptionPause_endedById_fkey" FOREIGN KEY ("endedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionChange" ADD CONSTRAINT "CustomerSubscriptionChange_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionChange" ADD CONSTRAINT "CustomerSubscriptionChange_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CustomerSubscription"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionChange" ADD CONSTRAINT "CustomerSubscriptionChange_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionChange" ADD CONSTRAINT "CustomerSubscriptionChange_answeredByUserId_fkey" FOREIGN KEY ("answeredByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CustomerSubscriptionChange" ADD CONSTRAINT "CustomerSubscriptionChange_handledById_fkey" FOREIGN KEY ("handledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- -----------------------------------------------------------------------------
-- Vincoli (Prisma non li scrive)
-- -----------------------------------------------------------------------------

-- Una pausa: chi l'ha messa; finita (ripresa o annullata) con chi e il giorno di ritorno; il ritorno
-- dopo la partenza, o uguale solo se annullata prima di cominciare (vuota).
ALTER TABLE "CustomerSubscriptionPause"
  ADD CONSTRAINT "CustomerSubscriptionPause_values_check" CHECK (
    "createdByKind" IN ('SHOP', 'BUYER')
    AND ("endedAt" IS NULL) = ("endedByKind" IS NULL)
    AND ("endedByKind" IS NULL OR "endedByKind" IN ('SHOP', 'BUYER'))
    AND ("endedById" IS NULL OR "endedAt" IS NOT NULL)
    AND ("endedAt" IS NULL OR "resumeDate" IS NOT NULL)
    AND (
      "resumeDate" IS NULL
      OR "resumeDate" > "startDate"
      OR ("resumeDate" = "startDate" AND "endedAt" IS NOT NULL)
    )
  );

-- Un cambio: lo stato e i suoi campi. In attesa e ritirato senza risposta né applicazione;
-- applicato con il giorno (la risposta c'è se l'ha accettato chi compra); rifiutato con la
-- risposta, il motivo facoltativo e, se la fioreria l'ha gestito, quando. Prima e dopo sono
-- oggetti (li valida il dominio); il messaggio della fioreria e il motivo senza spazi ai lati.
ALTER TABLE "CustomerSubscriptionChange"
  ADD CONSTRAINT "CustomerSubscriptionChange_values_check" CHECK (
    status IN ('PENDING', 'APPLIED', 'DECLINED', 'WITHDRAWN')
    AND "fromVersion" >= 1
    AND jsonb_typeof("before") = 'object'
    AND jsonb_typeof("after") = 'object'
    AND (
      "message" IS NULL
      OR (char_length("message") BETWEEN 1 AND 500 AND "message" = btrim("message"))
    )
    AND (
      "declineReason" IS NULL
      OR (status = 'DECLINED' AND char_length("declineReason") BETWEEN 1 AND 300
          AND "declineReason" = btrim("declineReason"))
    )
    AND ("answeredByUserId" IS NULL OR "answeredAt" IS NOT NULL)
    AND (status NOT IN ('PENDING', 'WITHDRAWN') OR "answeredAt" IS NULL)
    AND (status <> 'DECLINED' OR "answeredAt" IS NOT NULL)
    AND ((status = 'APPLIED') = ("appliedAt" IS NOT NULL))
    AND ("effectiveFrom" IS NULL OR status = 'APPLIED')
    AND ("handledAt" IS NULL OR status = 'DECLINED')
    AND ("handledById" IS NULL OR "handledAt" IS NOT NULL)
  );

-- Un cambio in attesa per abbonamento.
CREATE UNIQUE INDEX "CustomerSubscriptionChange_pending_key"
  ON "CustomerSubscriptionChange" ("tenantId", "subscriptionId")
  WHERE status = 'PENDING';

-- -----------------------------------------------------------------------------
-- RLS e la guardia di chi compra (tramite l'abbonamento della sua richiesta)
-- -----------------------------------------------------------------------------

SELECT app_enable_tenant_rls('"CustomerSubscriptionPause"');
SELECT app_enable_tenant_rls('"CustomerSubscriptionChange"');

DROP POLICY IF EXISTS buyer_request_guard ON "CustomerSubscriptionPause";
CREATE POLICY buyer_request_guard ON "CustomerSubscriptionPause" AS RESTRICTIVE FOR ALL
  USING (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "CustomerSubscription" s
      WHERE s."tenantId" = "CustomerSubscriptionPause"."tenantId"
        AND s.id = "CustomerSubscriptionPause"."subscriptionId"
        AND s."serviceRequestId" = app_buyer_request_id()
    )
  )
  WITH CHECK (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "CustomerSubscription" s
      WHERE s."tenantId" = "CustomerSubscriptionPause"."tenantId"
        AND s.id = "CustomerSubscriptionPause"."subscriptionId"
        AND s."serviceRequestId" = app_buyer_request_id()
    )
  );

DROP POLICY IF EXISTS buyer_request_guard ON "CustomerSubscriptionChange";
CREATE POLICY buyer_request_guard ON "CustomerSubscriptionChange" AS RESTRICTIVE FOR ALL
  USING (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "CustomerSubscription" s
      WHERE s."tenantId" = "CustomerSubscriptionChange"."tenantId"
        AND s.id = "CustomerSubscriptionChange"."subscriptionId"
        AND s."serviceRequestId" = app_buyer_request_id()
    )
  )
  WITH CHECK (
    app_buyer_request_id() IS NULL
    OR EXISTS (
      SELECT 1 FROM "CustomerSubscription" s
      WHERE s."tenantId" = "CustomerSubscriptionChange"."tenantId"
        AND s.id = "CustomerSubscriptionChange"."subscriptionId"
        AND s."serviceRequestId" = app_buyer_request_id()
    )
  );

-- -----------------------------------------------------------------------------
-- «Descargar mis datos»: le pause e i cambi degli abbonamenti della persona (dalla sua richiesta)
-- -----------------------------------------------------------------------------

CREATE FUNCTION app_buyer_subscription_pauses()
RETURNS TABLE (
  shop_name text,
  number integer,
  start_date date,
  resume_date date,
  created_by_kind text,
  created_at timestamp,
  ended_at timestamp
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
    SELECT t."displayName", s.number, p."startDate", p."resumeDate", p."createdByKind",
           p."createdAt", p."endedAt"
    FROM "CustomerSubscriptionPause" p
    JOIN "CustomerSubscription" s ON s."tenantId" = p."tenantId" AND s.id = p."subscriptionId"
    JOIN "ServiceRequest" r ON r."tenantId" = s."tenantId" AND r.id = s."serviceRequestId"
    JOIN "Tenant" t ON t.id = s."tenantId"
    WHERE s.kind = 'DELIVERY' AND r."buyerUserId" = person
    ORDER BY p."createdAt" DESC, p.id DESC
    LIMIT 500;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

CREATE FUNCTION app_buyer_subscription_changes()
RETURNS TABLE (
  shop_name text,
  number integer,
  status text,
  sent_at timestamp,
  answered_at timestamp,
  decline_reason text,
  applied_at timestamp,
  total_before_minor integer,
  total_after_minor integer,
  currency text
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
    SELECT t."displayName", s.number, c.status, c."sentAt", c."answeredAt",
           -- Il motivo è suo solo se ha risposto lei (o un conto che non c'è più, sulla sua richiesta).
           CASE WHEN c."answeredByUserId" IS NULL OR c."answeredByUserId" = person
                THEN c."declineReason" END,
           c."appliedAt",
           (c."before" ->> 'totalMinor')::integer, (c."after" ->> 'totalMinor')::integer,
           s.currency::text
    FROM "CustomerSubscriptionChange" c
    JOIN "CustomerSubscription" s ON s."tenantId" = c."tenantId" AND s.id = c."subscriptionId"
    JOIN "ServiceRequest" r ON r."tenantId" = s."tenantId" AND r.id = s."serviceRequestId"
    JOIN "Tenant" t ON t.id = s."tenantId"
    WHERE s.kind = 'DELIVERY' AND r."buyerUserId" = person
    ORDER BY c."sentAt" DESC, c.id DESC
    LIMIT 500;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
