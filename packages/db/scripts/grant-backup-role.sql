-- Privilegi del ruolo del backup sul database corrente (ADR-100): solo lettura.
-- Idempotente; da eseguire dopo la creazione del database (vedi setup-local-roles.sql).
-- Il ruolo vede tutte le righe solo con `app.bypass_rls=on` nelle opzioni della connessione, che
-- mette lo script del backup (packages/db/scripts/backup.ts); non scrive nelle tabelle.
-- I privilegi di default coprono le tabelle create dalle migrazioni future (di floral_owner).

GRANT CONNECT ON DATABASE :"DBNAME" TO floral_backup;
GRANT USAGE ON SCHEMA public TO floral_backup;
GRANT SELECT ON ALL TABLES IN SCHEMA public TO floral_backup;
GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO floral_backup;

ALTER DEFAULT PRIVILEGES FOR ROLE floral_owner IN SCHEMA public
  GRANT SELECT ON TABLES TO floral_backup;
ALTER DEFAULT PRIVILEGES FOR ROLE floral_owner IN SCHEMA public
  GRANT SELECT ON SEQUENCES TO floral_backup;
