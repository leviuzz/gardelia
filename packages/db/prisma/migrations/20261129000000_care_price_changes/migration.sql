-- Marketplace M6-2 «Correggi le piante» (ADR-090): il prezzo nuovo di un contratto di Floral Care,
-- mandato al cliente dopo aver corretto le piante. Il cliente lo legge in Mi Floral Care (solo chi
-- vede i soldi) e risponde con la funzione del portale; accettato, lo applica il lavoro giornaliero
-- dal mese dopo.

-- CreateTable
CREATE TABLE "CarePriceChange" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "subscriptionId" UUID NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'PENDING',
    "fromPriceVersion" INTEGER NOT NULL,
    "before" JSONB NOT NULL,
    "after" JSONB NOT NULL,
    "sentById" UUID,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "answeredAt" TIMESTAMP(3),
    "answeredByUserId" UUID,
    "declineReason" TEXT,
    "appliedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CarePriceChange_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CarePriceChange_tenantId_subscriptionId_idx" ON "CarePriceChange"("tenantId", "subscriptionId");

-- CreateIndex
CREATE INDEX "CarePriceChange_tenantId_status_idx" ON "CarePriceChange"("tenantId", "status");

-- CreateIndex
CREATE UNIQUE INDEX "CarePriceChange_tenantId_id_key" ON "CarePriceChange"("tenantId", "id");

-- AddForeignKey
ALTER TABLE "CarePriceChange" ADD CONSTRAINT "CarePriceChange_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarePriceChange" ADD CONSTRAINT "CarePriceChange_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CustomerSubscription"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarePriceChange" ADD CONSTRAINT "CarePriceChange_sentById_fkey" FOREIGN KEY ("sentById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CarePriceChange" ADD CONSTRAINT "CarePriceChange_answeredByUserId_fkey" FOREIGN KEY ("answeredByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- -----------------------------------------------------------------------------
-- Valori
-- -----------------------------------------------------------------------------

ALTER TABLE "CarePriceChange" ADD CONSTRAINT "CarePriceChange_values_check" CHECK (
  "status" IN ('PENDING', 'ACCEPTED', 'DECLINED', 'WITHDRAWN', 'APPLIED')
  AND jsonb_typeof("before") = 'object'
  AND jsonb_typeof("after") = 'object'
  AND "fromPriceVersion" >= 1
  AND (("answeredAt" IS NOT NULL) = ("status" IN ('ACCEPTED', 'DECLINED', 'APPLIED')))
  AND ("declineReason" IS NULL OR "status" = 'DECLINED')
  AND ("declineReason" IS NULL OR char_length("declineReason") BETWEEN 1 AND 300)
  AND (("appliedAt" IS NOT NULL) = ("status" = 'APPLIED'))
);

-- Una aperta per contratto: in attesa del cliente o accettata e non ancora applicata.
CREATE UNIQUE INDEX "CarePriceChange_open_key" ON "CarePriceChange" ("tenantId", "subscriptionId")
  WHERE "status" IN ('PENDING', 'ACCEPTED');

-- -----------------------------------------------------------------------------
-- Tenancy: RLS; il portale legge solo quelle del suo contratto, e solo chi vede i soldi
-- -----------------------------------------------------------------------------

SELECT app_enable_tenant_rls('"CarePriceChange"');
SELECT app_enable_portal_read(
  '"CarePriceChange"',
  '"subscriptionId" = app_portal_subscription_id() AND app_portal_money()'
);

-- -----------------------------------------------------------------------------
-- La risposta del cliente (Mi Floral Care): solo sulla richiesta in attesa del contratto che la
-- persona vede con i soldi, e solo con il contratto aperto. L'utente e il contratto SOLO dal
-- contesto del portale, mai da un parametro (CLAUDE.md §4.3). Restituisce lo stato nuovo, o NULL
-- se la richiesta non è più in attesa (o non è sua).
-- -----------------------------------------------------------------------------

CREATE FUNCTION app_portal_answer_price_change(p_change uuid, p_accept boolean, p_reason text)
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
  reason text := nullif(btrim(coalesce(p_reason, '')), '');
  next_status text := CASE WHEN p_accept THEN 'ACCEPTED' ELSE 'DECLINED' END;
  changed integer;
BEGIN
  IF person IS NULL OR tenant IS NULL OR sub IS NULL THEN
    RETURN NULL;
  END IF;
  IF reason IS NOT NULL AND char_length(reason) > 300 THEN
    RAISE EXCEPTION 'care_price_change_reason_too_long';
  END IF;
  PERFORM set_config('app.bypass_rls', 'on', true);
  IF NOT EXISTS (
    SELECT 1 FROM app_portal_visible_contracts(person) v
    JOIN "CustomerSubscription" s ON s."tenantId" = v.tenant_id AND s.id = v.subscription_id
    WHERE v.tenant_id = tenant AND v.subscription_id = sub
      AND v.can_see_money AND NOT v.read_only AND s.status IN ('ACTIVE', 'PAUSED')
  ) THEN
    PERFORM set_config('app.bypass_rls', previous, true);
    RETURN NULL;
  END IF;
  UPDATE "CarePriceChange"
  SET status = next_status,
      "answeredAt" = stamp,
      "answeredByUserId" = person,
      "declineReason" = CASE WHEN p_accept THEN NULL ELSE reason END,
      "updatedAt" = stamp
  WHERE id = p_change AND "tenantId" = tenant AND "subscriptionId" = sub AND status = 'PENDING';
  GET DIAGNOSTICS changed = ROW_COUNT;
  PERFORM set_config('app.bypass_rls', previous, true);
  RETURN CASE WHEN changed = 1 THEN next_status ELSE NULL END;
END;
$$;
