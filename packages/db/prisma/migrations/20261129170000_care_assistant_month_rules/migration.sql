-- Revisione di M6 (ADR-085, M6-3): le domande del mese dell'assistente, con il loro canone, solo
-- nei mesi in cui il contratto è in corso, e la scelta del lavoro di ogni giorno che non resta
-- ferma sulle fiorerie senza saldo.
--  - Il mese è quello di oggi nell'ora della fioreria. Un contratto confermato in anticipo che parte
--    il mese dopo non riceve (e non paga) il mese della conferma; uno con l'ultimo giorno prima del
--    primo del mese non riceve il mese nuovo, anche se lo stesso giro lo chiude più tardi. È la
--    regola di `careAssistantMonthDue` nel dominio, che il servizio ricontrolla sotto lock.
--  - Un contratto entra nella scelta solo se il saldo della fioreria (crediti PLANT_ASSISTANT
--    comprati meno quelli dati ai contratti) basta per le sue domande del mese. Prima i contratti
--    senza saldo restavano ogni giorno in testa (ORDER BY id LIMIT) e potevano lasciare fuori
--    quelli delle altre fiorerie. Quando la fioreria compra crediti tornano nella scelta da soli.

CREATE OR REPLACE FUNCTION app_care_assistant_monthly_due(max_rows integer)
RETURNS TABLE (tenant_id uuid, subscription_id uuid, period date)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT s."tenantId", s.id, m.month
    FROM "CustomerSubscription" s
    JOIN "Tenant" t ON t.id = s."tenantId"
    CROSS JOIN LATERAL (
      SELECT date_trunc('month', (now() AT TIME ZONE t.timezone))::date AS month
    ) m
    WHERE s.kind = 'CARE'
      AND s.status = 'ACTIVE'
      AND s."assistantEnabled"
      AND t.status = 'ACTIVE'
      AND date_trunc('month', s."startDate"::timestamp)::date <= m.month
      AND (s."endDate" IS NULL OR s."endDate" >= m.month)
      AND NOT EXISTS (
        SELECT 1
        FROM "AssistantCreditAllocation" a
        WHERE a."tenantId" = s."tenantId"
          AND a."subscriptionId" = s.id
          AND a.kind = 'MONTHLY'
          AND a.period = m.month
      )
      AND (
        SELECT coalesce(sum(g.units), 0)
        FROM "AiCreditGrant" g
        WHERE g."tenantId" = s."tenantId" AND g.feature = 'PLANT_ASSISTANT'
      ) - (
        SELECT coalesce(sum(a.credits), 0)
        FROM "AssistantCreditAllocation" a
        WHERE a."tenantId" = s."tenantId"
      ) >= s."assistantMonthlyCredits"
    ORDER BY s.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
