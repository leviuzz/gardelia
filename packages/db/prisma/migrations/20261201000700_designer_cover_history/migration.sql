-- ADR-098 (Diseñador: vasi e misura nel boceto, copertina, storico).

-- La forma di un contenitore nel boceto: solo per i contenitori, una delle quattro. Vuota = si
-- decide dal nome («Caja sombrerera» → caja), se no florero: nessun dato da migrare.
ALTER TABLE "CatalogItem" ADD COLUMN "containerShape" TEXT;
ALTER TABLE "CatalogItem" ADD CONSTRAINT "CatalogItem_containerShape_check" CHECK (
  "containerShape" IS NULL
  OR ("type" = 'CONTAINER' AND "containerShape" IN ('VASE', 'BOX', 'BASKET', 'POT'))
);

-- La copertina scelta dal fiorista: la foto vera (`PHOTO`) o un'immagine dell'IA (`AI`, con la sua
-- riga); vuota = automatica. L'immagine è della stessa fioreria (chiave composita); può essere di
-- un altro disegno con la stessa composizione (la cache delle immagini è per contenuto). Le righe di
-- `AiJob` non si cancellano mai (un disegno eliminato le stacca, ADR-051): `NO ACTION` conta solo
-- quando si cancella la fioreria, e lì il controllo arriva a fine istruzione, quando anche il
-- disegno non c'è più.
ALTER TABLE "BouquetConfiguration" ADD COLUMN "coverJobId" UUID,
ADD COLUMN "coverKind" TEXT;
ALTER TABLE "BouquetConfiguration" ADD CONSTRAINT "BouquetConfiguration_cover_check" CHECK (
  ("coverKind" IS NULL OR "coverKind" IN ('PHOTO', 'AI'))
  AND (("coverKind" IS NOT DISTINCT FROM 'AI') = ("coverJobId" IS NOT NULL))
);

CREATE INDEX "BouquetConfiguration_tenantId_coverJobId_idx" ON "BouquetConfiguration"("tenantId", "coverJobId");

ALTER TABLE "BouquetConfiguration" ADD CONSTRAINT "BouquetConfiguration_tenantId_coverJobId_fkey" FOREIGN KEY ("tenantId", "coverJobId") REFERENCES "AiJob"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Le immagini di un disegno, dalla più nuova («Tutte le versioni»).
CREATE INDEX "AiJob_tenantId_bouquetConfigurationId_createdAt_idx" ON "AiJob"("tenantId", "bouquetConfigurationId", "createdAt");
