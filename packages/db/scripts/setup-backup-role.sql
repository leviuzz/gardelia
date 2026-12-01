-- =============================================================================
-- Gardelia — ruolo del backup su un Postgres gestito (Neon), ADR-100.
--
-- Da eseguire UNA volta nell'editor SQL di Neon, collegati come proprietario del database
-- (`neondb_owner`), DOPO aver sostituito la password qui sotto con una generata
-- (vedi docs/DEPLOY_VERCEL.md). Non salvare mai la password vera in questo file.
--
-- gardelia_backup non scrive nelle tabelle: NON superuser, NON BYPASSRLS, solo SELECT, e di
-- default ogni sua transazione è in sola lettura (contro gli errori: il ruolo stesso la può
-- cambiare). Vede tutte le righe con `app.bypass_rls=on` nelle opzioni della connessione, che mette
-- lo script del backup (packages/db/scripts/backup.ts) ma che chiunque si colleghi con lui può
-- mettere, e come ogni ruolo può chiamare le funzioni del database dell'app, alcune delle quali
-- scrivono. Il suo indirizzo con la password è quindi un segreto come la password del database:
-- se uscisse, cambiala subito (docs/RUNBOOK.md §6).
-- =============================================================================

CREATE ROLE gardelia_backup LOGIN PASSWORD 'SOSTITUISCI-CON-LA-PASSWORD-GENERATA'
  NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;

ALTER ROLE gardelia_backup SET default_transaction_read_only = on;

GRANT CONNECT ON DATABASE neondb TO gardelia_backup;
GRANT USAGE ON SCHEMA public TO gardelia_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO gardelia_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO gardelia_backup;

-- Le tabelle create dalle migrazioni future (eseguite da neondb_owner) saranno leggibili da
-- gardelia_backup senza altri GRANT.
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO gardelia_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE neondb_owner IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO gardelia_backup;
