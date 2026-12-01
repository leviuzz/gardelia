-- Livelli del piano (D-23, ADR-102): le funzioni e gli utenti di Esencial, Profesional e Premium, e
-- gli utenti extra che la piattaforma aggiunge a una fioreria. Nessun prezzo (D-16/17, P-04). I numeri
-- (immagini incluse 0 / 15 / 30, utenti 2 / 3 / 5) sono quelli PROPOSTI in D-23.
--
-- Prima di questa migrazione nessun livello aveva `floralCare`: con i livelli accesi nessuno avrebbe
-- avuto Floral Care (nascosto dalla fase di prova, D-29).

-- -----------------------------------------------------------------------------
-- Utenti extra (add-on): 0–50, li scrive solo la piattaforma (le policy della tabella non cambiano).
-- -----------------------------------------------------------------------------

ALTER TABLE "TenantSubscription" ADD COLUMN "extraUsers" INTEGER NOT NULL DEFAULT 0;

ALTER TABLE "TenantSubscription"
  ADD CONSTRAINT "TenantSubscription_extraUsers_check" CHECK ("extraUsers" BETWEEN 0 AND 50);

-- -----------------------------------------------------------------------------
-- Le funzioni dei tre livelli. «Disegna il tuo ramo» (storefrontDesigner) solo nel Premium.
-- -----------------------------------------------------------------------------

SELECT set_config('app.bypass_rls', 'on', false);

UPDATE "SaasPlan"
SET "entitlements" = '{"bouquetBuilder": false, "inventory": false, "floralCare": false, "storefrontDesigner": false, "aiPreviewsPerMonth": 0, "includedUsers": 2}'::jsonb,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "code" = 'ESSENTIAL';

UPDATE "SaasPlan"
SET "entitlements" = '{"bouquetBuilder": true, "inventory": true, "floralCare": true, "storefrontDesigner": false, "aiPreviewsPerMonth": 15, "includedUsers": 3}'::jsonb,
    "updatedAt" = CURRENT_TIMESTAMP
WHERE "code" = 'PROFESSIONAL';

INSERT INTO "SaasPlan" ("id", "code", "entitlements", "updatedAt")
VALUES (
  gen_random_uuid(),
  'PREMIUM',
  '{"bouquetBuilder": true, "inventory": true, "floralCare": true, "storefrontDesigner": true, "aiPreviewsPerMonth": 30, "includedUsers": 5}'::jsonb,
  CURRENT_TIMESTAMP
)
ON CONFLICT ("code") DO NOTHING;

SELECT set_config('app.bypass_rls', '', false);
