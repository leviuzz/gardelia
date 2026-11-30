-- Marketplace M8-2 (ADR-094): «Ripeti l'ordine» ricorda da quale ordine nasce la bozza. Così la
-- bozza riparte dal modo, dall'indirizzo e da chi riceve di quell'ordine anche con il ritiro (una
-- bozza nuova nasce «ritiro» senza dati), e la pagina dice «Da PED-0042».

ALTER TABLE "Order" ADD COLUMN "repeatedFromOrderId" UUID;

-- Lo stesso tenant (FK composita). NO ACTION: gli ordini non si cancellano (solo con la fioreria,
-- tutti insieme, e il controllo arriva a fine istruzione).
ALTER TABLE "Order" ADD CONSTRAINT "Order_tenantId_repeatedFromOrderId_fkey" FOREIGN KEY ("tenantId", "repeatedFromOrderId") REFERENCES "Order"("tenantId", "id") ON DELETE NO ACTION ON UPDATE CASCADE;

-- Un ordine non nasce da sé stesso.
ALTER TABLE "Order" ADD CONSTRAINT "Order_repeatedFrom_check" CHECK ("repeatedFromOrderId" IS NULL OR "repeatedFromOrderId" <> "id");

CREATE INDEX "Order_tenantId_repeatedFromOrderId_idx" ON "Order"("tenantId", "repeatedFromOrderId");
