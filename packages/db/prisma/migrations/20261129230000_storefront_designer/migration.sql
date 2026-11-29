-- Marketplace M9-1 «Disegna il tuo ramo» (ADR-092): chi compra compone il suo ramo nella vetrina con
-- gli articoli che la fioreria offre, uno per uno; l'ordine porta il disegno (origine STOREFRONT) e
-- il boceto che ha visto; lo stesso invio due volte fa un ordine solo.

-- Chi ha composto il ramo: la fioreria nel Diseñador o chi compra nella vetrina (il Diseñador
-- legge solo i suoi).
CREATE TYPE "BouquetOrigin" AS ENUM ('SHOP', 'STOREFRONT');

DROP INDEX "BouquetConfiguration_tenantId_status_updatedAt_idx";

ALTER TABLE "BouquetConfiguration" ADD COLUMN     "origin" "BouquetOrigin" NOT NULL DEFAULT 'SHOP';

CREATE INDEX "BouquetConfiguration_tenantId_origin_status_updatedAt_idx" ON "BouquetConfiguration"("tenantId", "origin", "status", "updatedAt");

-- Il consenso della fioreria, articolo per articolo: solo componenti del Diseñador (fiori, verde,
-- carta, vasi, accessori), attivi e non misure. Archiviare o collegare come misura lo toglie nella
-- stessa istruzione. Indice parziale per la pagina della vetrina.
ALTER TABLE "CatalogItem" ADD COLUMN     "isDesignerOnline" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "CatalogItem"
  ADD CONSTRAINT "CatalogItem_isDesignerOnline_check"
    CHECK (
      NOT "isDesignerOnline"
      OR (
        "type" IN ('CUT_FLOWER', 'FOLIAGE', 'PACKAGING', 'CONTAINER', 'ACCESSORY')
        AND "status" = 'ACTIVE'
        AND "sizeOfItemId" IS NULL
      )
    );

CREATE INDEX "CatalogItem_designer_idx" ON "CatalogItem" ("tenantId", "type")
  WHERE "isDesignerOnline";

-- La scheda «Disegna il tuo ramo» si accende solo con gli ordini online accesi (spegnendo gli ordini
-- si spegne anche lei, nella stessa istruzione).
ALTER TABLE "OnlineStore" ADD COLUMN     "designerEnabled" BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE "OnlineStore"
  ADD CONSTRAINT "OnlineStore_designer_check"
    CHECK (NOT "designerEnabled" OR "ordersEnabled");

-- La chiave del modulo d'ordine della vetrina: unica per fioreria (NULL per gli altri ordini).
ALTER TABLE "Order" ADD COLUMN     "submitKey" UUID;

CREATE UNIQUE INDEX "Order_tenantId_submitKey_key" ON "Order"("tenantId", "submitKey");

-- Il boceto salvato all'invio: solo sulle righe del Diseñador, sotto la cartella della fioreria.
ALTER TABLE "OrderLine" ADD COLUMN     "sketchKey" TEXT;

ALTER TABLE "OrderLine"
  ADD CONSTRAINT "OrderLine_sketchKey_check"
    CHECK (
      "sketchKey" IS NULL
      OR (
        "kind" = 'BUILDER'
        AND "sketchKey" LIKE 'tenants/' || "tenantId"::text || '/order-sketches/%'
      )
    );
