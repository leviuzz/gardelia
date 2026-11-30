-- M7 (revisione): il lavoro di ogni giorno non riceve più le consegne in pausa.
--
-- `app_delivery_subscriptions_due` (20261130235500_delivery_subscriptions) dava come «da fare»
-- anche una consegna dei prossimi 2 giorni caduta in una pausa (M7-2): il lavoro non creava niente
-- e l'abbonamento tornava in lista a ogni giro, davanti agli altri (ORDER BY tenant e id). Con 500
-- abbonamenti così il lavoro non arrivava più agli altri. Ora una consegna in pausa (dal giorno
-- della partenza, compreso, al giorno del ritorno, escluso; senza ritorno finché non si riprende)
-- non conta, come nelle regole del dominio (`pausedOn`). Il resto è uguale.

CREATE OR REPLACE FUNCTION app_delivery_subscriptions_due(max_rows integer)
RETURNS TABLE (tenant_id uuid, subscription_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  IF max_rows IS NULL OR max_rows < 1 THEN
    RETURN;
  END IF;
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT s."tenantId", s.id
    FROM "CustomerSubscription" s
    JOIN "Tenant" t ON t.id = s."tenantId"
    WHERE s.kind = 'DELIVERY' AND s.status = 'ACTIVE' AND t.status = 'ACTIVE'
      AND (
        (s."endDate" IS NOT NULL AND s."endDate" < (now() AT TIME ZONE t.timezone)::date)
        OR EXISTS (
          SELECT 1
          FROM generate_series(0, 2) AS g(n)
          CROSS JOIN LATERAL (
            SELECT ((now() AT TIME ZONE t.timezone)::date + g.n) AS day
          ) d
          WHERE extract(dow FROM d.day) = s.weekday
            AND d.day >= s."startDate"
            AND (s."endDate" IS NULL OR d.day <= s."endDate")
            AND NOT EXISTS (
              SELECT 1 FROM "Order" o
              WHERE o."tenantId" = s."tenantId" AND o."subscriptionId" = s.id
                AND o."subscriptionDate" = d.day
            )
            AND NOT EXISTS (
              SELECT 1 FROM "CustomerSubscriptionSkip" k
              WHERE k."tenantId" = s."tenantId" AND k."subscriptionId" = s.id
                AND k.date = d.day AND k."undoneAt" IS NULL
            )
            AND NOT EXISTS (
              SELECT 1 FROM "CustomerSubscriptionPause" p
              WHERE p."tenantId" = s."tenantId" AND p."subscriptionId" = s.id
                AND p."startDate" <= d.day
                AND (p."resumeDate" IS NULL OR d.day < p."resumeDate")
            )
        )
      )
    ORDER BY s."tenantId", s.id
    LIMIT least(max_rows, 500);
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
