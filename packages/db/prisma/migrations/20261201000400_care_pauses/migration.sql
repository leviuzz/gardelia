-- La pausa dei contratti di Floral Care (ADR-097). Usa la tabella delle pause di M7-2
-- (`CustomerSubscriptionPause`: dal primo giorno senza visite, compreso, al primo in cui tornano,
-- escluso): nessuna colonna nuova.
--
-- 1. La chiave delle visite generate non conta più quelle annullate dalla pausa: con «Riprendi» una
--    data della pausa torna con la stessa versione del calendario, e la riga annullata resta com'era
--    (per l'addebito, il credito e la storia).
-- 2. Il portale (Mi Floral Care) legge le pause del proprio contratto, per dirle al cliente.
--
-- Nessun dato scritto.

DROP INDEX "CareVisit_generation_key";

-- Generare due volte non crea doppioni: una visita per contratto, versione e data originale (le
-- visite extra restano fuori, e quelle annullate dalla pausa non occupano più la data).
CREATE UNIQUE INDEX "CareVisit_generation_key" ON "CareVisit"("tenantId", "subscriptionId", "scheduleVersion", "originalDate")
  WHERE NOT "isExtra" AND "cancelReason" IS DISTINCT FROM 'PAUSE';

SELECT app_enable_portal_read(
  '"CustomerSubscriptionPause"',
  '"subscriptionId" = app_portal_subscription_id()'
);
