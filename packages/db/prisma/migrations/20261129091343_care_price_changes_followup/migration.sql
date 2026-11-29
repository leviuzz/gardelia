-- Marketplace M6-2a «Prezzo nuovo dopo aver corretto le piante» (ADR-090), seconda parte: il «no»
-- gestito dalla fioreria, il prezzo accettato e poi ritirato a fine contratto, le funzioni per il
-- lavoro di ogni giorno e per i dati della persona, il segno «precio nuevo por revisar» nel conto.

-- AlterTable
ALTER TABLE "CarePriceChange" ADD COLUMN     "handledAt" TIMESTAMP(3),
ADD COLUMN     "handledById" UUID;

-- AddForeignKey
ALTER TABLE "CarePriceChange" ADD CONSTRAINT "CarePriceChange_handledById_fkey" FOREIGN KEY ("handledById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- -----------------------------------------------------------------------------
-- Valori: la risposta c'è sugli accettati, rifiutati e applicati, mai su quelli in attesa; un
-- ritirato può averla (accettato e ritirato perché il contratto è finito prima di applicarlo).
-- Il «no» gestito solo sui rifiutati, e chi l'ha gestito solo con la data.
-- -----------------------------------------------------------------------------

ALTER TABLE "CarePriceChange" DROP CONSTRAINT "CarePriceChange_values_check";
ALTER TABLE "CarePriceChange" ADD CONSTRAINT "CarePriceChange_values_check" CHECK (
  "status" IN ('PENDING', 'ACCEPTED', 'DECLINED', 'WITHDRAWN', 'APPLIED')
  AND jsonb_typeof("before") = 'object'
  AND jsonb_typeof("after") = 'object'
  AND "fromPriceVersion" >= 1
  AND ("status" <> 'PENDING' OR "answeredAt" IS NULL)
  AND ("status" NOT IN ('ACCEPTED', 'DECLINED', 'APPLIED') OR "answeredAt" IS NOT NULL)
  AND ("declineReason" IS NULL OR "status" = 'DECLINED')
  AND ("declineReason" IS NULL OR char_length("declineReason") BETWEEN 1 AND 300)
  AND (("appliedAt" IS NOT NULL) = ("status" = 'APPLIED'))
  AND ("handledAt" IS NULL OR "status" = 'DECLINED')
  AND ("handledById" IS NULL OR "handledAt" IS NOT NULL)
);

-- I «no» ancora da gestire, per «Da gestire» e per il filtro dell'elenco dei contratti.
CREATE INDEX "CarePriceChange_declined_idx" ON "CarePriceChange" ("tenantId", "subscriptionId")
  WHERE "status" = 'DECLINED' AND "handledAt" IS NULL;

-- -----------------------------------------------------------------------------
-- Il lavoro di ogni giorno: i prezzi accettati da applicare, di contratti aperti nelle fiorerie
-- attive (come gli altri lavori di Floral Care, solo gli ID; il resto si legge con la RLS).
-- -----------------------------------------------------------------------------

CREATE FUNCTION app_care_price_changes_to_apply(max_rows integer)
RETURNS TABLE (tenant_id uuid, subscription_id uuid, change_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT c."tenantId", c."subscriptionId", c.id
    FROM "CarePriceChange" c
    JOIN "Tenant" t ON t.id = c."tenantId"
    JOIN "CustomerSubscription" s ON s."tenantId" = c."tenantId" AND s.id = c."subscriptionId"
    WHERE c.status = 'ACCEPTED'
      AND t.status = 'ACTIVE'
      AND s.status IN ('ACTIVE', 'PAUSED')
    ORDER BY c."answeredAt", c.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- -----------------------------------------------------------------------------
-- «Descargar mis datos»: le risposte della persona ai prezzi nuovi, in tutte le fiorerie. Solo le
-- sue (dall'utente della sessione, mai da un parametro); accettato anche se poi applicato o
-- ritirato a fine contratto.
-- -----------------------------------------------------------------------------

CREATE FUNCTION app_buyer_care_price_answers()
RETURNS TABLE (
  shop_name text,
  contract_number integer,
  answered_at timestamp,
  answer text,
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
    SELECT t."displayName", s.number, c."answeredAt",
           CASE WHEN c.status = 'DECLINED' THEN 'DECLINED' ELSE 'ACCEPTED' END,
           c."declineReason"
    FROM "CarePriceChange" c
    JOIN "Tenant" t ON t.id = c."tenantId"
    JOIN "CustomerSubscription" s ON s."tenantId" = c."tenantId" AND s.id = c."subscriptionId"
    WHERE c."answeredByUserId" = person
      AND c."answeredAt" IS NOT NULL
    ORDER BY c."answeredAt", c.id
    LIMIT 5000;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- -----------------------------------------------------------------------------
-- Mi Floral Care nel conto: in più il segno «precio nuevo por revisar», solo per chi vede i prezzi
-- e può rispondere (non in sola lettura). Cambia il tipo restituito: DROP + CREATE.
-- -----------------------------------------------------------------------------

DROP FUNCTION app_buyer_care_contracts();
CREATE FUNCTION app_buyer_care_contracts()
RETURNS TABLE (
  tenant_id uuid,
  subscription_id uuid,
  shop_slug text,
  shop_name text,
  shop_timezone text,
  number integer,
  status text,
  read_only boolean,
  can_see_money boolean,
  customer_name text,
  site_label text,
  site_line text,
  end_date date,
  next_visit_date date,
  next_visit_start integer,
  due_minor integer,
  currency text,
  unread_count integer,
  price_change_pending boolean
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
    SELECT v.tenant_id, v.subscription_id, t.slug, t."displayName", t.timezone, s.number,
           s.status::text, v.read_only, v.can_see_money, c."displayName",
           addr.label, addr."addressLine1", s."endDate",
           nv."scheduledDate", nv."startMinutes",
           CASE WHEN v.can_see_money THEN (
             SELECT coalesce(sum(greatest(ch."totalMinor" - ch."paidMinor", 0)), 0)::integer
             FROM "CareCharge" ch
             WHERE ch."tenantId" = v.tenant_id AND ch."subscriptionId" = v.subscription_id
           ) ELSE NULL END,
           s.currency::text,
           (
             SELECT count(*)::integer
             FROM "CareMessage" m
             WHERE m."tenantId" = v.tenant_id AND m."subscriptionId" = v.subscription_id
               AND m."authorKind" = 'SHOP'
               AND m."createdAt" > coalesce((
                 SELECT r."readAt" FROM "CarePortalRead" r
                 WHERE r."tenantId" = v.tenant_id AND r."subscriptionId" = v.subscription_id
                   AND r."userId" = person
               ), '-infinity'::timestamp)
           ),
           (v.can_see_money AND NOT v.read_only AND EXISTS (
             SELECT 1 FROM "CarePriceChange" pc
             WHERE pc."tenantId" = v.tenant_id AND pc."subscriptionId" = v.subscription_id
               AND pc.status = 'PENDING'
           ))
    FROM app_portal_visible_contracts(person) v
    JOIN "Tenant" t ON t.id = v.tenant_id
    JOIN "CustomerSubscription" s ON s."tenantId" = v.tenant_id AND s.id = v.subscription_id
    JOIN "Customer" c ON c."tenantId" = v.tenant_id AND c.id = v.customer_id
    LEFT JOIN "CustomerAddress" addr
      ON addr."tenantId" = s."tenantId" AND addr.id = s."customerAddressId"
    LEFT JOIN LATERAL (
      SELECT cv."scheduledDate", cv."startMinutes"
      FROM "CareVisit" cv
      WHERE cv."tenantId" = s."tenantId" AND cv."subscriptionId" = s.id
        AND cv.status = 'SCHEDULED'
        AND cv."scheduledDate" >= (now() AT TIME ZONE t.timezone)::date
      ORDER BY cv."scheduledDate", cv."startMinutes"
      LIMIT 1
    ) nv ON true
    ORDER BY v.read_only, t."displayName", s.number
    LIMIT 100;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
