-- Marketplace M2-2 «Complementi, armado e upsell» (ADR-091): i complementi di un prodotto, i
-- floreros nel negozio e la confezione «Ármalo en ramo» nelle Impostazioni del negozio.

-- «Ármalo en ramo»: acceso o spento, il prezzo per ramo (anche 0, obbligatorio se acceso) e la carta
-- facoltativa, un articolo della stessa fioreria (FK composita; che sia una carta attiva lo controlla
-- il servizio). NO ACTION: alla cancellazione della fioreria tutto se ne va nella stessa istruzione.
ALTER TABLE "OnlineStore" ADD COLUMN     "arrangeEnabled" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "arrangeFeeMinor" INTEGER,
ADD COLUMN     "arrangePaperItemId" UUID;

ALTER TABLE "OnlineStore"
  ADD CONSTRAINT "OnlineStore_arrange_check"
    CHECK (
      ("arrangeFeeMinor" IS NULL OR "arrangeFeeMinor" >= 0)
      AND (NOT "arrangeEnabled" OR "arrangeFeeMinor" IS NOT NULL)
    );

ALTER TABLE "OnlineStore" ADD CONSTRAINT "OnlineStore_tenantId_arrangePaperItemId_fkey" FOREIGN KEY ("tenantId", "arrangePaperItemId") REFERENCES "CatalogItem"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- I complementi di un prodotto: fino a 6 (il limite e i tipi nel servizio, con il prodotto
-- bloccato), mai sé stesso, uno per coppia, nell'ordine della fioreria.
CREATE TABLE "CatalogItemExtra" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "itemId" UUID NOT NULL,
    "extraItemId" UUID NOT NULL,
    "sortOrder" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CatalogItemExtra_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "CatalogItemExtra_self_check" CHECK ("itemId" <> "extraItemId"),
    CONSTRAINT "CatalogItemExtra_sortOrder_check" CHECK ("sortOrder" BETWEEN 0 AND 5)
);

CREATE INDEX "CatalogItemExtra_tenantId_itemId_sortOrder_idx" ON "CatalogItemExtra"("tenantId", "itemId", "sortOrder");

CREATE INDEX "CatalogItemExtra_tenantId_extraItemId_idx" ON "CatalogItemExtra"("tenantId", "extraItemId");

CREATE UNIQUE INDEX "CatalogItemExtra_tenantId_itemId_extraItemId_key" ON "CatalogItemExtra"("tenantId", "itemId", "extraItemId");

ALTER TABLE "CatalogItemExtra" ADD CONSTRAINT "CatalogItemExtra_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CatalogItemExtra" ADD CONSTRAINT "CatalogItemExtra_tenantId_itemId_fkey" FOREIGN KEY ("tenantId", "itemId") REFERENCES "CatalogItem"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "CatalogItemExtra" ADD CONSTRAINT "CatalogItemExtra_tenantId_extraItemId_fkey" FOREIGN KEY ("tenantId", "extraItemId") REFERENCES "CatalogItem"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

SELECT app_enable_tenant_rls('"CatalogItemExtra"');

-- I floreros (contenitori) possono andare nel negozio, come complementi e nella scheda
-- «Accesorios» (ONLINE_ITEM_TYPES nel dominio).
ALTER TABLE "CatalogItem" DROP CONSTRAINT "CatalogItem_isOnline_type_check";
ALTER TABLE "CatalogItem"
  ADD CONSTRAINT "CatalogItem_isOnline_type_check"
    CHECK (NOT "isOnline" OR "type" IN ('BOUQUET', 'PLANT', 'CUT_FLOWER', 'ACCESSORY', 'CONTAINER'));

-- Ricerca delle fiorerie e sitemap con i floreros: stesse colonne, stessa sicurezza (solo fiorerie
-- attive con la tienda pubblicata, bypass della RLS solo dentro la funzione).
CREATE OR REPLACE FUNCTION app_public_store_directory()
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
  occasions text[]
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
               AND i.type IN ('BOUQUET', 'PLANT', 'CUT_FLOWER', 'ACCESSORY', 'CONTAINER'))
    FROM "Tenant" t
    JOIN "OnlineStore" s ON s."tenantId" = t.id
    LEFT JOIN "Location" l ON l."tenantId" = t.id AND l."isPrimary"
    WHERE t.status = 'ACTIVE' AND s."isPublished"
    ORDER BY t."displayName";
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

CREATE OR REPLACE FUNCTION app_public_sitemap(max_rows integer)
RETURNS TABLE (slug text, item_id uuid, updated_at timestamp)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT entries.slug, entries.item_id, entries.updated_at
    FROM (
      SELECT t.slug, NULL::uuid AS item_id, s."updatedAt" AS updated_at, 0 AS kind
        FROM "Tenant" t
        JOIN "OnlineStore" s ON s."tenantId" = t.id
       WHERE t.status = 'ACTIVE' AND s."isPublished"
      UNION ALL
      SELECT t.slug, i.id, i."updatedAt", 1
        FROM "CatalogItem" i
        JOIN "Tenant" t ON t.id = i."tenantId"
        JOIN "OnlineStore" s ON s."tenantId" = t.id
       WHERE t.status = 'ACTIVE' AND s."isPublished"
         AND i."isOnline" AND i.status = 'ACTIVE'
         AND i.type IN ('BOUQUET', 'PLANT', 'CUT_FLOWER', 'ACCESSORY', 'CONTAINER')
    ) AS entries
    ORDER BY entries.kind, entries.slug, entries.item_id
    LIMIT greatest(least(max_rows, 50000), 0);
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
