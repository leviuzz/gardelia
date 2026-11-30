-- V1 passo 7 «Email e promemoria» (ADR-096).
--
-- 1. Il preventivo per email al cliente del banco: quante email sono partite (al massimo 5) e
--    l'ultima, per i limiti di «Manda per email».
-- 2. Il riassunto del giorno per la squadra: la scelta di ogni persona sull'appartenenza (vuota =
--    il default del ruolo: acceso per proprietario e gerente, spento per lo staff), una riga per
--    persona, fioreria e giorno presa in carico prima di mandare (o segnata SKIPPED se per quella
--    persona il giorno è vuoto, così la fioreria esce dal giro), e la funzione che dà al lavoro di
--    ogni giorno le fiorerie con qualcuno a cui mandarlo oggi.
--
-- Nessun dato scritto: le colonne nuove partono vuote o a zero.

-- CreateEnum
CREATE TYPE "DailySummaryEmailStatus" AS ENUM ('SENDING', 'SENT', 'FAILED', 'SKIPPED');

-- AlterTable
ALTER TABLE "Membership" ADD COLUMN     "dailySummary" BOOLEAN;

-- AlterTable
ALTER TABLE "Quote" ADD COLUMN     "emailCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastEmailedAt" TIMESTAMP(3);

-- CreateTable
CREATE TABLE "DailySummaryEmail" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "membershipId" UUID NOT NULL,
    "day" DATE NOT NULL,
    "status" "DailySummaryEmailStatus" NOT NULL DEFAULT 'SENDING',
    "attempts" INTEGER NOT NULL DEFAULT 1,
    "sentAt" TIMESTAMP(3),
    "lastError" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "DailySummaryEmail_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "DailySummaryEmail_tenantId_id_key" ON "DailySummaryEmail"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "DailySummaryEmail_tenantId_membershipId_day_key" ON "DailySummaryEmail"("tenantId", "membershipId", "day");

-- AddForeignKey
ALTER TABLE "DailySummaryEmail" ADD CONSTRAINT "DailySummaryEmail_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "DailySummaryEmail" ADD CONSTRAINT "DailySummaryEmail_tenantId_membershipId_fkey" FOREIGN KEY ("tenantId", "membershipId") REFERENCES "Membership"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;


-- -----------------------------------------------------------------------------
-- Vincoli
-- -----------------------------------------------------------------------------

-- Al massimo 5 email per preventivo; l'ultima c'è se e solo se ne è partita almeno una.
ALTER TABLE "Quote"
  ADD CONSTRAINT "Quote_email_check" CHECK (
    "emailCount" BETWEEN 0 AND 5
    AND ("emailCount" = 0) = ("lastEmailedAt" IS NULL)
  );

-- Al massimo 3 tentativi; partita = con l'ora; l'errore è solo un codice breve.
ALTER TABLE "DailySummaryEmail"
  ADD CONSTRAINT "DailySummaryEmail_values_check" CHECK (
    "attempts" BETWEEN 1 AND 3
    AND ("status" = 'SENT') = ("sentAt" IS NOT NULL)
    AND ("lastError" IS NULL OR char_length("lastError") BETWEEN 1 AND 60)
  );

SELECT app_enable_tenant_rls('"DailySummaryEmail"');

-- -----------------------------------------------------------------------------
-- A chi mandare il riassunto oggi
-- -----------------------------------------------------------------------------

-- Le fiorerie attive e LIVE (mai le demo, ADR-016) con almeno una persona a cui oggi, nel fuso della
-- fioreria, il riassunto non è ancora partito: appartenenza attiva, persona attiva con l'email
-- verificata, riassunto acceso (la sua scelta o il default del ruolo), e per oggi nessuna riga
-- partita o saltata (giorno vuoto), nessuna fallita 3 volte, nessuna in invio da meno di un'ora.
-- Solo gli ID: il lavoro rilegge tutto nel contesto della fioreria (RLS). L'ordine cambia ogni
-- giorno (una permutazione fissa per giorno): se il giro non le serve tutte, non restano indietro
-- sempre le stesse.
CREATE FUNCTION app_daily_summaries_due(max_rows integer)
RETURNS TABLE (tenant_id uuid)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  utc_now timestamp := now() AT TIME ZONE 'UTC';
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);
  RETURN QUERY
    SELECT t.id
    FROM "Tenant" t
    WHERE t.status = 'ACTIVE'
      AND t.mode = 'LIVE'
      AND EXISTS (
        SELECT 1
        FROM "Membership" m
        JOIN "User" u ON u.id = m."userId"
        LEFT JOIN "DailySummaryEmail" today
          ON today."tenantId" = m."tenantId"
          AND today."membershipId" = m.id
          AND today.day = (now() AT TIME ZONE t.timezone)::date
        WHERE m."tenantId" = t.id
          AND m.status = 'ACTIVE'
          AND u.status = 'ACTIVE'
          AND u."emailVerified"
          AND coalesce(m."dailySummary", m.role IN ('OWNER', 'MANAGER'))
          AND (
            today.id IS NULL
            OR (today.status = 'FAILED' AND today.attempts < 3)
            OR (today.status = 'SENDING' AND today."updatedAt" < utc_now - interval '60 minutes')
          )
      )
    ORDER BY md5(t.id::text || utc_now::date::text)
    LIMIT max_rows;
  PERFORM set_config('app.bypass_rls', previous, true);
END;
$$;
