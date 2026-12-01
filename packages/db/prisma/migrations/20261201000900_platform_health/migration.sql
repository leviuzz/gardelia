-- Salute della coda delle immagini (ADR-100): la usano la manutenzione di ogni giorno (avviso se la
-- coda è ferma) e la «Panoramica» del pannello della piattaforma. Solo numeri, mai dati delle
-- fiorerie. Contano solo le fiorerie attive, come chi prende i lavori (`app_claim_ai_job`): i lavori
-- di una fioreria sospesa aspettano apposta.
--  - in attesa: QUEUED già pronti (`runAfter` passato);
--  - in corso: RUNNING;
--  - ferme: RUNNING con il turno scaduto da almeno `stale_minutes` (nessuno le ha riprese);
--  - la più vecchia in attesa, in minuti dal momento in cui era pronta.
CREATE OR REPLACE FUNCTION app_ai_queue_health(stale_minutes integer)
RETURNS TABLE (
  queued integer,
  running integer,
  stalled_running integer,
  oldest_queued_minutes integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  utc_now timestamp := now() AT TIME ZONE 'UTC';
  stale interval := make_interval(mins => greatest(coalesce(stale_minutes, 0), 1));
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
  SELECT
    (count(*) FILTER (WHERE j.status = 'QUEUED' AND j."runAfter" <= utc_now))::integer,
    (count(*) FILTER (WHERE j.status = 'RUNNING'))::integer,
    (count(*) FILTER (WHERE j.status = 'RUNNING' AND j."lockedUntil" < utc_now - stale))::integer,
    floor(
      extract(epoch FROM utc_now - min(j."runAfter") FILTER (
        WHERE j.status = 'QUEUED' AND j."runAfter" <= utc_now
      )) / 60
    )::integer
  FROM "AiJob" AS j
  WHERE j.status IN ('QUEUED', 'RUNNING')
    AND EXISTS (SELECT 1 FROM "Tenant" AS t WHERE t.id = j."tenantId" AND t.status = 'ACTIVE');
  PERFORM set_config('app.bypass_rls', previous, true);
END
$$;
