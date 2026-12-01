-- Report → «Preventivi» (BI-01 P1, ADR-103): quando un preventivo è stato inviato al cliente la prima
-- volta. Un preventivo tornato in bozza o annullato dopo l'invio resta «inviato»; il cliente decide
-- nel tempo fra l'invio e il sì. Da qui la scrive `applyQuoteTransitionTx` al primo invio.

ALTER TABLE "Quote" ADD COLUMN "sentAt" TIMESTAMP(3);

-- I preventivi fatti nel periodo dei Report.
CREATE INDEX "Quote_tenantId_createdAt_idx" ON "Quote"("tenantId", "createdAt");

-- -----------------------------------------------------------------------------
-- I preventivi di prima: la prima riga del registro che li manda in «Inviato»; se il registro non
-- c'è (dati di prova scritti a mano), per quelli arrivati al cliente l'ultimo cambio di stato di un
-- inviato o, per gli altri, il giorno in cui sono nati (un'approssimazione, detta in ADR-103).
-- -----------------------------------------------------------------------------

SELECT set_config('app.bypass_rls', 'on', false);

UPDATE "Quote" q
SET "sentAt" = s."firstSent"
FROM (
  SELECT a."tenantId", a."entityId", MIN(a."createdAt") AS "firstSent"
  FROM "AuditLog" a
  WHERE a."action" = 'quote.status_changed'
    AND a."entityType" = 'Quote'
    AND a."metadata"->>'to' = 'SENT'
  GROUP BY a."tenantId", a."entityId"
) s
WHERE q."tenantId" = s."tenantId" AND q."id"::text = s."entityId" AND q."sentAt" IS NULL;

UPDATE "Quote"
SET "sentAt" = CASE
  WHEN "status" = 'SENT' THEN COALESCE("statusChangedAt", "createdAt")
  ELSE "createdAt"
END
WHERE "sentAt" IS NULL AND "status" IN ('SENT', 'ACCEPTED', 'REJECTED', 'EXPIRED');

SELECT set_config('app.bypass_rls', '', false);
