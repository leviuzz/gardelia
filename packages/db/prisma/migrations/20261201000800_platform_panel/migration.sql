-- Pannello della piattaforma (ADR-099): interruttori globali, sospensione delle fiorerie solo dalla
-- piattaforma, lavori dell'IA fermi con la pausa e solo per fiorerie attive, indice del registro.
-- Nessun dato scritto: una tabella degli interruttori vuota vuol dire «niente in pausa».

-- -----------------------------------------------------------------------------
-- Interruttori globali: una riga sola, leggibile da tutti, scrivibile solo dalla piattaforma.
-- -----------------------------------------------------------------------------
CREATE TABLE "PlatformSettings" (
    "id" SMALLINT NOT NULL DEFAULT 1,
    "aiImagesPaused" BOOLEAN NOT NULL DEFAULT false,
    "plantAssistantPaused" BOOLEAN NOT NULL DEFAULT false,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "PlatformSettings_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "PlatformSettings_singleton_check" CHECK ("id" = 1)
);

ALTER TABLE "PlatformSettings" ENABLE ROW LEVEL SECURITY;
ALTER TABLE "PlatformSettings" FORCE ROW LEVEL SECURITY;

CREATE POLICY platform_settings_read ON "PlatformSettings" FOR SELECT USING (true);
CREATE POLICY platform_settings_insert ON "PlatformSettings" FOR INSERT
  WITH CHECK (app_rls_bypass());
CREATE POLICY platform_settings_update ON "PlatformSettings" FOR UPDATE
  USING (app_rls_bypass()) WITH CHECK (app_rls_bypass());
CREATE POLICY platform_settings_delete ON "PlatformSettings" FOR DELETE
  USING (app_rls_bypass());

-- -----------------------------------------------------------------------------
-- Sospensione: solo la piattaforma mette o toglie SUSPENDED. Una fioreria non tocca la propria riga
-- sospesa e non si sospende da sola (policy RESTRICTIVE, in AND con tenant_update).
-- -----------------------------------------------------------------------------
CREATE POLICY tenant_suspension_guard ON "Tenant" AS RESTRICTIVE FOR UPDATE
  USING ("status" <> 'SUSPENDED' OR app_rls_bypass())
  WITH CHECK ("status" <> 'SUSPENDED' OR app_rls_bypass());

-- -----------------------------------------------------------------------------
-- Lavori dell'IA: con la pausa delle immagini non si prende nessun lavoro (restano in coda e
-- partono alla ripresa); mai lavori di fiorerie non attive (sospese o in eliminazione).
-- -----------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION app_claim_ai_job(
  lease_seconds integer,
  only_tenant uuid DEFAULT NULL,
  max_running integer DEFAULT NULL
)
RETURNS TABLE (job_id uuid, tenant_id uuid, requested_by uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  utc_now timestamp := now() AT TIME ZONE 'UTC';
  running integer;
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  -- Un prelievo alla volta su tutta la piattaforma (il lock si rilascia a fine transazione).
  PERFORM pg_advisory_xact_lock(hashtext('floral:ai-claim'));

  -- Lease scaduto e tentativi esauriti: il job fallisce (non consuma crediti).
  UPDATE "AiJob"
  SET status = 'FAILED', "errorCode" = 'lease_expired', "finishedAt" = utc_now,
      "lockedUntil" = NULL, "usageUnits" = 0, "updatedAt" = utc_now
  WHERE status = 'RUNNING' AND "lockedUntil" < utc_now AND attempts >= "maxAttempts"
    AND (only_tenant IS NULL OR "tenantId" = only_tenant);

  -- Pausa delle immagini con l'IA (pannello della piattaforma): niente da prendere.
  IF EXISTS (SELECT 1 FROM "PlatformSettings" WHERE id = 1 AND "aiImagesPaused") THEN
    PERFORM set_config('app.bypass_rls', previous, true);
    RETURN;
  END IF;

  IF max_running IS NOT NULL THEN
    SELECT count(*) INTO running
    FROM "AiJob"
    WHERE status = 'RUNNING' AND "lockedUntil" >= utc_now;
    IF running >= max_running THEN
      PERFORM set_config('app.bypass_rls', previous, true);
      RETURN;
    END IF;
  END IF;

  RETURN QUERY
    UPDATE "AiJob" AS j
    SET status = 'RUNNING',
        attempts = j.attempts + 1,
        "startedAt" = utc_now,
        "lockedUntil" = utc_now + make_interval(secs => lease_seconds),
        "updatedAt" = utc_now
    WHERE j.id = (
      SELECT c.id
      FROM "AiJob" AS c
      WHERE c.attempts < c."maxAttempts"
        AND (only_tenant IS NULL OR c."tenantId" = only_tenant)
        AND (
          (c.status = 'QUEUED' AND c."runAfter" <= utc_now)
          OR (c.status = 'RUNNING' AND c."lockedUntil" < utc_now)
        )
        AND EXISTS (
          SELECT 1 FROM "Tenant" AS t WHERE t.id = c."tenantId" AND t.status = 'ACTIVE'
        )
      ORDER BY c."runAfter", c."createdAt"
      LIMIT 1
      FOR UPDATE SKIP LOCKED
    )
    RETURNING j.id, j."tenantId", j."requestedById";

  PERFORM set_config('app.bypass_rls', previous, true);
  RETURN;
END
$$;

-- -----------------------------------------------------------------------------
-- Registro del pannello: eventi senza fioreria (piattaforma e sicurezza) e operazioni della
-- piattaforma dentro le fiorerie (CLI o pannello), dal più nuovo.
-- -----------------------------------------------------------------------------
CREATE INDEX "AuditLog_platform_createdAt_idx" ON "AuditLog" ("createdAt" DESC)
  WHERE "tenantId" IS NULL OR ("metadata" ->> 'via') IN ('platform-cli', 'platform-panel');
