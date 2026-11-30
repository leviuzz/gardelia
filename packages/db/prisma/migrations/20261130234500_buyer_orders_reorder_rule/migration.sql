-- Revisione di M8 (ADR-094): «Pedir de nuevo» sulle righe di «Mis pedidos» con la stessa regola della
-- pagina dell'ordine (`getBuyerOrder`) e di `buyerReorderLines`:
--  - la tienda pubblicata è `isPublished` (ritirarla lascia `publishedAt` com'era: il pulsante
--    restava acceso con la tienda ritirata);
--  - c'è qualcosa da rimettere nel carrello: una riga del catalogo, o il ramo disegnato nella vetrina
--    (M9-1) con «Disegna il tuo ramo» acceso. Un ordine con sole righe libere (un preventivo di M5)
--    non lo offre più.
-- Stessa firma e stessa sicurezza di 20261130230000_buyer_orders_reorder.

CREATE OR REPLACE FUNCTION app_buyer_orders()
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
  can_reorder boolean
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
           (o.status IN ('DELIVERED', 'PICKED_UP', 'CANCELLED') AND t.status = 'ACTIVE'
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
             ))
    FROM "Order" o
    JOIN "Tenant" t ON t.id = o."tenantId"
    WHERE o."buyerUserId" = buyer
    ORDER BY o."createdAt" DESC
    LIMIT 100;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
