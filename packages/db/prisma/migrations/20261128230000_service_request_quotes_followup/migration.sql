-- M5-2, correzioni della revisione di M5 (ADR-089).
--
-- 1. Le foto dei messaggi delle richieste tolte da proprietario o gerente si cancellano subito,
--    ma se la cancellazione dei file fallisce il lavoro giornaliero deve riprovarle (come per i
--    messaggi degli ordini): `photoRemovedAt` entra fra i candidati.
-- 2. L'indice delle richieste aperte di una persona (limite di 5) comprende anche le accettate.
-- 3. Il lavoro giornaliero che salva come scaduti i preventivi inviati riporta fra le nuove la
--    richiesta collegata (con preventivo → nuova), come fa `followQuoteStatusTx` nel codice:
--    così la richiesta torna in «Da gestire» e chi compra non vede «Con cotización» senza un
--    preventivo da guardare.

CREATE OR REPLACE FUNCTION app_service_request_message_photos_to_purge(retention_days integer, max_rows integer)
RETURNS TABLE (tenant_id uuid, message_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  now_utc timestamp := now() AT TIME ZONE 'UTC';
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT m."tenantId", m.id
    FROM "ServiceRequestMessage" m
    JOIN "ServiceRequest" r ON r."tenantId" = m."tenantId" AND r.id = m."requestId"
    WHERE m."photoKey" IS NOT NULL
      AND m."photoDeletedAt" IS NULL
      AND (
        m."photoRemovedAt" IS NOT NULL
        OR (
          r.status IN ('DECLINED', 'CANCELLED', 'CLOSED')
          AND r."statusChangedAt" + make_interval(days => retention_days) <= now_utc
        )
      )
    ORDER BY m."createdAt", m.id
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;

DROP INDEX "ServiceRequest_buyer_open_idx";
CREATE INDEX "ServiceRequest_buyer_open_idx" ON "ServiceRequest" ("tenantId", "buyerUserId")
  WHERE "status" IN ('NEW', 'QUOTED', 'ACCEPTED');

CREATE OR REPLACE FUNCTION app_expire_overdue()
RETURNS TABLE (quotes_expired integer, invitations_expired integer)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  utc_now timestamp := now() AT TIME ZONE 'UTC';
  quotes integer;
  invitations integer;
  portal_invitations integer;
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);

  -- Stessa regola di effectiveQuoteStatus (packages/domain): scaduto dal giorno DOPO validUntil.
  -- La richiesta collegata (M5-2) segue il preventivo: con preventivo → nuova. Un solo preventivo
  -- aperto per richiesta (indice unico parziale), quindi scaduto questo non ne resta un altro.
  WITH expired AS (
    UPDATE "Quote" AS q
    SET status = 'EXPIRED', "statusChangedAt" = utc_now, "updatedAt" = utc_now
    FROM "Tenant" AS t
    WHERE q."tenantId" = t.id
      AND q.status = 'SENT'
      AND q."validUntil" IS NOT NULL
      AND q."validUntil" < (now() AT TIME ZONE t.timezone)::date
    RETURNING q."tenantId", q."serviceRequestId"
  ), requests AS (
    UPDATE "ServiceRequest" AS r
    SET status = 'NEW', "statusChangedAt" = utc_now, "updatedAt" = utc_now
    FROM expired AS e
    WHERE e."serviceRequestId" IS NOT NULL
      AND r."tenantId" = e."tenantId"
      AND r.id = e."serviceRequestId"
      AND r.status = 'QUOTED'
    RETURNING r.id
  )
  SELECT count(*)::integer INTO quotes FROM expired;

  UPDATE "Invitation"
  SET status = 'EXPIRED', "updatedAt" = utc_now
  WHERE status = 'PENDING' AND "expiresAt" < utc_now;
  GET DIAGNOSTICS invitations = ROW_COUNT;

  UPDATE "CarePortalInvite"
  SET status = 'EXPIRED', "updatedAt" = utc_now
  WHERE status = 'PENDING' AND "expiresAt" <= utc_now;
  GET DIAGNOSTICS portal_invitations = ROW_COUNT;

  PERFORM set_config('app.bypass_rls', previous, true);
  RETURN QUERY SELECT quotes, invitations + portal_invitations;
END;
$$;
