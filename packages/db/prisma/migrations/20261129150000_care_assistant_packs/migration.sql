-- Marketplace M6-3b «Pacchetti chiesti dal cliente» (ADR-085, ADR-090; founder, 25/11, DECISO).
--
--  - `AssistantCreditRequest`: chi vede i prezzi in Mi Floral Care chiede il pacchetto del suo
--    contratto (domande e prezzo copiati dal contratto, mai dal browser); la fioreria lo approva
--    (crediti `PACK` dal suo saldo, il prezzo nel prossimo addebito) o lo rifiuta con un motivo
--    facoltativo. Una sola in attesa per contratto; annullata se il contratto finisce o perde
--    l'assistente.
--  - Il portale la scrive SOLO con `app_portal_assistant_request` (CLAUDE.md §4.3: i crediti del
--    portale solo con le funzioni `app_portal_assistant_*`) e la legge solo con i prezzi visibili.
--  - Le allocazioni con un prezzo (`MONTHLY`, `PACK`) si leggono dal portale con i prezzi
--    visibili: l'addebito dice «Paquete de 100 consultas».

-- CreateTable
CREATE TABLE "AssistantCreditRequest" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "requestedByUserId" UUID,
    "credits" INTEGER NOT NULL,
    "priceMinor" INTEGER NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "declineReason" TEXT,
    "decidedAt" TIMESTAMP(3),
    "decidedByUserId" UUID,
    "allocationId" UUID,
    "submitKey" UUID NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "AssistantCreditRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "AssistantCreditRequest_submitKey_key" ON "AssistantCreditRequest"("submitKey");

-- CreateIndex
CREATE INDEX "AssistantCreditRequest_tenantId_subscriptionId_createdAt_idx" ON "AssistantCreditRequest"("tenantId", "subscriptionId", "createdAt");

-- CreateIndex
CREATE INDEX "AssistantCreditRequest_tenantId_status_idx" ON "AssistantCreditRequest"("tenantId", "status");

-- CreateIndex
CREATE INDEX "AssistantCreditRequest_requestedByUserId_idx" ON "AssistantCreditRequest"("requestedByUserId");

-- CreateIndex
CREATE INDEX "AssistantCreditRequest_decidedByUserId_idx" ON "AssistantCreditRequest"("decidedByUserId");

-- CreateIndex
CREATE UNIQUE INDEX "AssistantCreditRequest_tenantId_id_key" ON "AssistantCreditRequest"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "AssistantCreditRequest_tenantId_subscriptionId_allocationId_key" ON "AssistantCreditRequest"("tenantId", "subscriptionId", "allocationId");

-- AddForeignKey
ALTER TABLE "AssistantCreditRequest" ADD CONSTRAINT "AssistantCreditRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantCreditRequest" ADD CONSTRAINT "AssistantCreditRequest_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CustomerSubscription"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantCreditRequest" ADD CONSTRAINT "AssistantCreditRequest_requestedByUserId_fkey" FOREIGN KEY ("requestedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantCreditRequest" ADD CONSTRAINT "AssistantCreditRequest_decidedByUserId_fkey" FOREIGN KEY ("decidedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "AssistantCreditRequest" ADD CONSTRAINT "AssistantCreditRequest_tenantId_subscriptionId_allocationI_fkey" FOREIGN KEY ("tenantId", "subscriptionId", "allocationId") REFERENCES "AssistantCreditAllocation"("tenantId", "subscriptionId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- -----------------------------------------------------------------------------
-- Vincoli
-- -----------------------------------------------------------------------------

-- Domande e prezzo come il pacchetto del contratto; lo stato con le sue colonne. Attenzione: un
-- CHECK passa con NULL, quindi ogni ramo dice esplicitamente IS NULL / IS NOT NULL.
ALTER TABLE "AssistantCreditRequest" ADD CONSTRAINT "AssistantCreditRequest_values_check" CHECK (
  "credits" BETWEEN 1 AND 500
  AND "priceMinor" BETWEEN 1 AND 1000000000
  AND "status" IN ('PENDING', 'APPROVED', 'DECLINED', 'CANCELLED')
  AND (("status" = 'PENDING') = ("decidedAt" IS NULL))
  AND (("status" = 'APPROVED') = ("allocationId" IS NOT NULL))
  AND (
    "declineReason" IS NULL
    OR ("status" = 'DECLINED' AND char_length("declineReason") BETWEEN 1 AND 300)
  )
);

-- Una sola richiesta in attesa per contratto.
CREATE UNIQUE INDEX "AssistantCreditRequest_pending_key"
  ON "AssistantCreditRequest"("tenantId", "subscriptionId")
  WHERE "status" = 'PENDING';

-- I pacchetti approvati: da 1 a 500 domande, con un prezzo, senza mese.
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
    OR (
      "kind" = 'PACK'
      AND "credits" BETWEEN 1 AND 500
      AND "priceMinor" BETWEEN 1 AND 1000000000
      AND "period" IS NULL
    )
  );

-- -----------------------------------------------------------------------------
-- RLS
-- -----------------------------------------------------------------------------
SELECT app_enable_tenant_rls('"AssistantCreditRequest"');

-- Portale: le richieste del contratto, solo per chi vede i prezzi (sono soldi).
SELECT app_enable_portal_read(
  '"AssistantCreditRequest"',
  '"subscriptionId" = app_portal_subscription_id() AND app_portal_money()'
);
-- Portale: le allocazioni con un prezzo (canone e pacchetti), per le righe dell'addebito.
SELECT app_enable_portal_read(
  '"AssistantCreditAllocation"',
  '"subscriptionId" = app_portal_subscription_id() AND app_portal_money() AND "kind" IN (''MONTHLY'', ''PACK'')'
);

-- -----------------------------------------------------------------------------
-- «Pedir consultas» dal portale: la persona e il contratto solo dal contesto del portale; il
-- pacchetto letto dal contratto. Restituisce l'id della richiesta (anche quella già creata con la
-- stessa chiave: doppio clic), un codice se non si può chiedere, NULL senza accesso.
-- -----------------------------------------------------------------------------

CREATE FUNCTION app_portal_assistant_request(p_submit uuid)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  person uuid := app_current_user_id();
  tenant uuid := app_portal_tenant_id();
  sub uuid := app_portal_subscription_id();
  stamp timestamp := now() AT TIME ZONE 'UTC';
  contract record;
  existing uuid;
  created uuid;
BEGIN
  IF person IS NULL OR tenant IS NULL OR sub IS NULL OR p_submit IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM set_config('app.bypass_rls', 'on', true);
  -- Solo chi vede i prezzi, e non in sola lettura (contratto finito da meno di 30 giorni).
  IF NOT EXISTS (
    SELECT 1 FROM app_portal_visible_contracts(person) v
    WHERE v.tenant_id = tenant AND v.subscription_id = sub AND v.can_see_money
  ) THEN
    PERFORM set_config('app.bypass_rls', previous, true);
    RETURN NULL;
  END IF;
  -- Lo stesso lock del contratto della fioreria: la richiesta e l'approvazione vanno in fila.
  SELECT s.status, s."assistantEnabled", s."assistantPackCredits", s."assistantPackPriceMinor"
    INTO contract
    FROM "CustomerSubscription" s
    WHERE s."tenantId" = tenant AND s.id = sub
    FOR UPDATE;
  IF NOT FOUND THEN
    PERFORM set_config('app.bypass_rls', previous, true);
    RETURN NULL;
  END IF;
  SELECT r.id INTO existing FROM "AssistantCreditRequest" r
    WHERE r."submitKey" = p_submit AND r."tenantId" = tenant AND r."subscriptionId" = sub
      AND r."requestedByUserId" = person;
  IF existing IS NOT NULL THEN
    PERFORM set_config('app.bypass_rls', previous, true);
    RETURN existing::text;
  END IF;
  IF contract.status NOT IN ('ACTIVE', 'PAUSED') THEN
    PERFORM set_config('app.bypass_rls', previous, true);
    RETURN 'assistant_contract_closed';
  END IF;
  IF NOT contract."assistantEnabled"
     OR contract."assistantPackCredits" IS NULL
     OR contract."assistantPackPriceMinor" IS NULL THEN
    PERFORM set_config('app.bypass_rls', previous, true);
    RETURN 'assistant_pack_unavailable';
  END IF;
  IF EXISTS (
    SELECT 1 FROM "AssistantCreditRequest" r
    WHERE r."tenantId" = tenant AND r."subscriptionId" = sub AND r.status = 'PENDING'
  ) THEN
    PERFORM set_config('app.bypass_rls', previous, true);
    RETURN 'assistant_pack_pending';
  END IF;
  created := gen_random_uuid();
  INSERT INTO "AssistantCreditRequest" (
    id, "tenantId", "subscriptionId", "requestedByUserId", credits, "priceMinor", status,
    "submitKey", "createdAt", "updatedAt"
  ) VALUES (
    created, tenant, sub, person, contract."assistantPackCredits",
    contract."assistantPackPriceMinor", 'PENDING', p_submit, stamp, stamp
  );
  PERFORM set_config('app.bypass_rls', previous, true);
  RETURN created::text;
END;
$$;

-- «Descargar mis datos»: le richieste di pacchetti della persona, in tutte le fiorerie, con il
-- motivo del rifiuto che la fioreria le ha scritto. Solo nel contesto della persona.
CREATE FUNCTION app_buyer_assistant_requests()
RETURNS TABLE (
  shop_name text,
  contract_number integer,
  created_at timestamp,
  credits integer,
  price_minor integer,
  currency text,
  status text,
  decided_at timestamp,
  decline_reason text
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
    SELECT t."displayName", s.number, r."createdAt", r.credits, r."priceMinor", s.currency::text,
      r.status, r."decidedAt", r."declineReason"
    FROM "AssistantCreditRequest" r
    JOIN "Tenant" t ON t.id = r."tenantId"
    JOIN "CustomerSubscription" s ON s."tenantId" = r."tenantId" AND s.id = r."subscriptionId"
    WHERE r."requestedByUserId" = person
    ORDER BY r."createdAt", r.id
    LIMIT 5000;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
