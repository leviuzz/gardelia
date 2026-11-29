-- Tamaños dei prodotti e colori scelti da chi compra (marketplace M2-1, ADR-091). Nessuna tabella
-- nuova: le colonne nuove stanno in tabelle che hanno già la loro RLS, e nessuna funzione SQL cambia
-- (un tamaño non va mai online da solo: ricerca, sitemap e conteggi contano già solo i principali).

-- Tamaños: il principale del gruppo e il nome del tamaño («Mediano»).
ALTER TABLE "CatalogItem" ADD COLUMN "sizeLabel" TEXT,
ADD COLUMN "sizeOfItemId" UUID;

-- Il principale di un tamaño è della stessa fioreria (FK composita).
CREATE INDEX "CatalogItem_tenantId_sizeOfItemId_idx" ON "CatalogItem"("tenantId", "sizeOfItemId");
ALTER TABLE "CatalogItem" ADD CONSTRAINT "CatalogItem_tenantId_sizeOfItemId_fkey" FOREIGN KEY ("tenantId", "sizeOfItemId") REFERENCES "CatalogItem"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- Le regole di una riga. Quelle del gruppo (al massimo 5, niente tamaños di un tamaño) le tiene il
-- servizio con il principale bloccato.
ALTER TABLE "CatalogItem"
  -- Un tamaño ha il suo nome, non è sé stesso e non decide il negozio: lo fa il principale (non va
  -- online da solo, non è in evidenza, non ha occasioni).
  ADD CONSTRAINT "CatalogItem_size_check" CHECK (
    "sizeOfItemId" IS NULL OR (
      "sizeLabel" IS NOT NULL
      AND "sizeOfItemId" <> "id"
      AND NOT "isOnline"
      AND "featuredAt" IS NULL
      AND cardinality("occasions") = 0
    )
  ),
  -- Tamaños e nomi di tamaño solo per i prodotti a pezzo (dominio `SIZE_ITEM_TYPES`).
  ADD CONSTRAINT "CatalogItem_size_type_check" CHECK (
    ("sizeOfItemId" IS NULL AND "sizeLabel" IS NULL)
    OR "type" IN ('BOUQUET', 'PLANT', 'ACCESSORY')
  ),
  -- Il nome del tamaño: senza spazi ai lati, da 1 a 40 caratteri (`CATALOG_SIZE_LIMITS.label`).
  ADD CONSTRAINT "CatalogItem_sizeLabel_check" CHECK (
    "sizeLabel" IS NULL
    OR (char_length("sizeLabel") BETWEEN 1 AND 40 AND "sizeLabel" = btrim("sizeLabel"))
  );

-- Un nome per gruppo fra i prodotti attivi, senza badare alle maiuscole. Il gruppo è il principale:
-- per lui il suo ID, per i tamaños `sizeOfItemId`. Un prodotto archiviato non tiene il nome.
CREATE UNIQUE INDEX "CatalogItem_sizeLabel_group_key" ON "CatalogItem"
  ("tenantId", COALESCE("sizeOfItemId", "id"), lower("sizeLabel"))
  WHERE "sizeLabel" IS NOT NULL AND "status" = 'ACTIVE';

-- Le due caselle di una riga della ricetta: «Il cliente sceglie il colore» (al massimo 3 righe per
-- ricetta, nel servizio con la ricetta bloccata) e «Mostra in "Incluye"» della vetrina.
ALTER TABLE "BouquetRecipeLine" ADD COLUMN "customerPicksColor" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "showOnline" BOOLEAN NOT NULL DEFAULT true;
