-- Marketplace M8-2 (ADR-094): «Pedir de nuevo» anche sulle righe di «Mis pedidos». La funzione dice
-- se l'ordine si ripete: chiuso (consegnato, ritirato o annullato), della fioreria attiva, con la
-- tienda pubblicata e gli ordini online accesi; la stessa regola di `buyerReorderLines`, che la
-- ricontrolla al momento. Cambia il tipo restituito, quindi si ricrea (stessa logica di
-- 20261126190000_order_changes).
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
               WHERE s."tenantId" = o."tenantId" AND s."publishedAt" IS NOT NULL
                 AND s."ordersEnabled"
             ))
    FROM "Order" o
    JOIN "Tenant" t ON t.id = o."tenantId"
    WHERE o."buyerUserId" = buyer
    ORDER BY o."createdAt" DESC
    LIMIT 100;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
