-- M7 (revisione): alla cancellazione del conto finiscono TUTTI gli abbonamenti aperti della persona.
--
-- `endBuyerSubscriptionsForDeletion` li cercava fra le richieste di `app_buyer_service_requests()`,
-- che dà solo le 100 più recenti: con più richieste, un abbonamento nato da una richiesta vecchia
-- restava attivo e i suoi ordini continuavano a nascere dopo la cancellazione del conto. Questa
-- funzione dà le richieste di tutti gli abbonamenti di consegne aperti (attivi o in pausa) della
-- persona del contesto, senza tetto (un abbonamento per richiesta), e solo gli ID.

CREATE FUNCTION app_buyer_open_delivery_subscriptions()
RETURNS TABLE (request_id uuid)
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
    SELECT r.id
    FROM "ServiceRequest" r
    JOIN "CustomerSubscription" s
      ON s."tenantId" = r."tenantId" AND s."serviceRequestId" = r.id
    WHERE r."buyerUserId" = person
      AND s.kind = 'DELIVERY'
      AND s.status IN ('ACTIVE', 'PAUSED')
    ORDER BY r."createdAt" ASC, r.id ASC;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
