-- Revisione di M8 (ADR-094): il riempimento di "firstResponseAt" in 20261130220000_order_reviews girava
-- senza aprire la RLS. Con FORCE ROW LEVEL SECURITY anche il ruolo delle migrazioni (proprietario
-- delle tabelle, ma non BYPASSRLS) è soggetto alle policy: non vedeva righe, e gli ordini online di
-- prima restavano senza il tempo di risposta nei Report. Lo stesso calcolo, solo dove manca (si può
-- rieseguire), dentro l'apertura della RLS come le altre migrazioni di dati: il primo passo fuori da
-- «Da accettare» fatto dalla squadra, o la richiesta di conferma dei cambi (M3-2).
SELECT set_config('app.bypass_rls', 'on', false);

UPDATE "Order" o
SET "firstResponseAt" = r.first_at
FROM (
  SELECT x."tenantId", x.id,
         LEAST(
           (SELECT min(e."createdAt") FROM "OrderStatusEvent" e
             WHERE e."tenantId" = x."tenantId" AND e."orderId" = x.id
               AND e."fromStatus" = 'PENDING_ACCEPTANCE'
               AND e."createdById" IS NOT NULL
               AND e."createdById" IS DISTINCT FROM x."buyerUserId"),
           (SELECT c."askedAt" FROM "OrderChangeRequest" c
             WHERE c."tenantId" = x."tenantId" AND c."orderId" = x.id)
         ) AS first_at
  FROM "Order" x
  WHERE x."placedOnline" AND x."firstResponseAt" IS NULL
) r
WHERE o."tenantId" = r."tenantId" AND o.id = r.id AND r.first_at IS NOT NULL
  AND o."firstResponseAt" IS NULL;

SELECT set_config('app.bypass_rls', '', false);
