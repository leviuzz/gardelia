-- M8-1 (ADR-094), dopo la lettura dei servizi: chi compra non vede le righe di "Tenant" (RLS: solo
-- la propria fioreria o quelle dove è nella squadra), quindi «Mis fechas especiales» non leggerebbe
-- il nome della fioreria da cui è nata una data. Questa funzione dà, per le date della persona del
-- contesto, solo nome e indirizzo della vetrina della fioreria (attiva) e se prende ordini online
-- («Pedir en {florería}»). Mai altro della fioreria; l'utente solo dal contesto.
CREATE FUNCTION app_buyer_occasion_shops()
RETURNS TABLE (
  occasion_id uuid,
  shop_slug text,
  shop_name text,
  orders_open boolean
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
    SELECT b.id, t.slug, t."displayName",
           coalesce(s."isPublished" AND s."ordersEnabled", false)
    FROM "BuyerOccasion" b
    JOIN "Tenant" t ON t.id = b."shopTenantId" AND t.status = 'ACTIVE'
    LEFT JOIN "OnlineStore" s ON s."tenantId" = t.id
    WHERE b."userId" = buyer
    ORDER BY b.id
    LIMIT 100;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

-- «Promociones de tus florerías» (`app_buyer_shop_consents`) cerca i clienti con il consenso per
-- email in tutte le fiorerie: un indice solo su quelli che contano.
CREATE INDEX "Customer_consent_email_idx" ON "Customer" (lower("email"))
  WHERE "email" IS NOT NULL AND "marketingConsent" AND "status" = 'ACTIVE';
