-- Marketplace M6-1 «Prenota Floral Care» (ADR-090): chi compra prenota Floral Care dalla vetrina
-- con il prezzo subito (dalle tariffe della fioreria, traslado compreso) e una fascia libera; la
-- fioreria accetta (il contratto parte da solo), propone un'altra fascia o rifiuta. La prenotazione
-- è una riga accanto alla richiesta di Floral Care (una per richiesta), dentro la guardia della
-- richiesta: chi compra la legge e risponde alla proposta solo per la sua richiesta.

-- AlterTable
ALTER TABLE "ServiceRequest" ADD COLUMN     "coordinatesAt" TIMESTAMP(3),
ADD COLUMN     "latitude" DOUBLE PRECISION,
ADD COLUMN     "longitude" DOUBLE PRECISION,
ADD COLUMN     "placeId" TEXT;

-- CreateTable
CREATE TABLE "CareBookingRequest" (
    "id" UUID NOT NULL,
    "tenantId" UUID NOT NULL,
    "requestId" UUID NOT NULL,
    "plantsSmall" INTEGER NOT NULL DEFAULT 0,
    "plantsMedium" INTEGER NOT NULL DEFAULT 0,
    "plantsLarge" INTEGER NOT NULL DEFAULT 0,
    "frequency" "CareFrequency" NOT NULL,
    "slotIds" UUID[],
    "startDate" DATE NOT NULL,
    "currency" CHAR(3) NOT NULL,
    "visitFeeMinor" INTEGER NOT NULL,
    "careMinor" INTEGER NOT NULL,
    "travelSurchargeMinor" INTEGER NOT NULL,
    "perVisitMinor" INTEGER NOT NULL,
    "monthMinMinor" INTEGER NOT NULL,
    "monthMaxMinor" INTEGER NOT NULL,
    "distanceMeters" INTEGER,
    "termsText" TEXT,
    "termsAcceptedAt" TIMESTAMP(3),
    "proposalRound" INTEGER NOT NULL DEFAULT 0,
    "proposalMessage" TEXT,
    "proposedAt" TIMESTAMP(3),
    "proposalAnswer" TEXT,
    "proposalAnsweredAt" TIMESTAMP(3),
    "proposalDeclineReason" TEXT,
    "subscriptionId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CareBookingRequest_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "CareBookingRequest_tenantId_id_key" ON "CareBookingRequest"("tenantId", "id");

-- CreateIndex
CREATE UNIQUE INDEX "CareBookingRequest_tenantId_requestId_key" ON "CareBookingRequest"("tenantId", "requestId");

-- CreateIndex
CREATE UNIQUE INDEX "CareBookingRequest_tenantId_subscriptionId_key" ON "CareBookingRequest"("tenantId", "subscriptionId");

-- AddForeignKey
ALTER TABLE "CareBookingRequest" ADD CONSTRAINT "CareBookingRequest_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareBookingRequest" ADD CONSTRAINT "CareBookingRequest_tenantId_requestId_fkey" FOREIGN KEY ("tenantId", "requestId") REFERENCES "ServiceRequest"("tenantId", "id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CareBookingRequest" ADD CONSTRAINT "CareBookingRequest_tenantId_subscriptionId_fkey" FOREIGN KEY ("tenantId", "subscriptionId") REFERENCES "CustomerSubscription"("tenantId", "id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- -----------------------------------------------------------------------------
-- Valori (Prisma non li esprime nel diff)
-- -----------------------------------------------------------------------------

-- La posizione dell'indirizzo della richiesta: latitudine e longitudine insieme, con la data.
ALTER TABLE "ServiceRequest" ADD CONSTRAINT "ServiceRequest_coordinates_check" CHECK (
  (("latitude" IS NULL) = ("longitude" IS NULL))
  AND (("latitude" IS NULL) = ("coordinatesAt" IS NULL))
  AND ("latitude" IS NULL OR "latitude" BETWEEN -90 AND 90)
  AND ("longitude" IS NULL OR "longitude" BETWEEN -180 AND 180)
  AND ("placeId" IS NULL OR char_length("placeId") <= 300)
);

ALTER TABLE "CareBookingRequest" ALTER COLUMN "slotIds" SET NOT NULL;

ALTER TABLE "CareBookingRequest" ADD CONSTRAINT "CareBookingRequest_values_check" CHECK (
  "plantsSmall" BETWEEN 0 AND 500
  AND "plantsMedium" BETWEEN 0 AND 500
  AND "plantsLarge" BETWEEN 0 AND 500
  AND "plantsSmall" + "plantsMedium" + "plantsLarge" >= 1
  AND cardinality("slotIds") BETWEEN 1 AND 3
  AND ("frequency" = 'WEEKLY' OR cardinality("slotIds") = 1)
  AND "visitFeeMinor" >= 0
  AND "careMinor" >= 0
  AND "travelSurchargeMinor" >= 0
  AND "perVisitMinor" = "visitFeeMinor" + "careMinor" + "travelSurchargeMinor"
  AND "monthMinMinor" >= 0
  AND "monthMinMinor" <= "monthMaxMinor"
  AND ("distanceMeters" IS NULL OR "distanceMeters" >= 0)
  AND ("termsText" IS NULL) = ("termsAcceptedAt" IS NULL)
  AND ("termsText" IS NULL OR char_length("termsText") BETWEEN 1 AND 4000)
);

-- La proposta: un giro dopo l'altro; la risposta (con il motivo solo per il «no») è del giro di
-- adesso e si azzera quando la fioreria propone di nuovo.
ALTER TABLE "CareBookingRequest" ADD CONSTRAINT "CareBookingRequest_proposal_check" CHECK (
  "proposalRound" >= 0
  AND (("proposalRound" = 0) = ("proposedAt" IS NULL))
  AND ("proposalRound" > 0 OR "proposalMessage" IS NULL)
  AND ("proposalMessage" IS NULL OR char_length("proposalMessage") BETWEEN 1 AND 500)
  AND ("proposalAnswer" IS NULL OR "proposalAnswer" IN ('ACCEPTED', 'DECLINED'))
  AND (("proposalAnswer" IS NULL) = ("proposalAnsweredAt" IS NULL))
  AND ("proposalAnswer" IS NULL OR "proposalRound" > 0)
  AND ("proposalDeclineReason" IS NULL OR "proposalAnswer" = 'DECLINED')
  AND ("proposalDeclineReason" IS NULL OR char_length("proposalDeclineReason") BETWEEN 1 AND 300)
);

-- -----------------------------------------------------------------------------
-- Tenancy: RLS e la guardia della richiesta (CLAUDE.md §4.1 e §4.3)
-- -----------------------------------------------------------------------------

SELECT app_enable_tenant_rls('"CareBookingRequest"');
SELECT app_enable_buyer_request_guard('"CareBookingRequest"', 'requestId');

-- -----------------------------------------------------------------------------
-- Le coordinate della richiesta si cancellano dopo 30 giorni con le altre (ADR-059)
-- -----------------------------------------------------------------------------

DROP FUNCTION app_purge_place_coordinates();

CREATE FUNCTION app_purge_place_coordinates()
RETURNS TABLE (
  addresses_purged integer,
  locations_purged integer,
  orders_purged integer,
  buyer_addresses_purged integer,
  requests_purged integer
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  previous text := coalesce(current_setting('app.bypass_rls', true), '');
  -- Fisso a 30 giorni (COORDINATES_TTL_DAYS nel dominio): nessun parametro da chiamare male.
  cutoff timestamp := (now() AT TIME ZONE 'UTC') - interval '30 days';
  addresses integer;
  locations integer;
  orders integer;
  buyer_addresses integer;
  requests integer;
BEGIN
  PERFORM set_config('app.bypass_rls', 'on', true);

  UPDATE "CustomerAddress"
  SET latitude = NULL, longitude = NULL, "coordinatesAt" = NULL
  WHERE "coordinatesAt" IS NOT NULL AND "coordinatesAt" < cutoff;
  GET DIAGNOSTICS addresses = ROW_COUNT;

  UPDATE "Location"
  SET latitude = NULL, longitude = NULL, "coordinatesAt" = NULL
  WHERE "coordinatesAt" IS NOT NULL AND "coordinatesAt" < cutoff;
  GET DIAGNOSTICS locations = ROW_COUNT;

  UPDATE "Order"
  SET "deliveryLatitude" = NULL, "deliveryLongitude" = NULL, "deliveryCoordinatesAt" = NULL
  WHERE "deliveryCoordinatesAt" IS NOT NULL AND "deliveryCoordinatesAt" < cutoff;
  GET DIAGNOSTICS orders = ROW_COUNT;

  UPDATE "BuyerAddress"
  SET latitude = NULL, longitude = NULL, "coordinatesAt" = NULL
  WHERE "coordinatesAt" IS NOT NULL AND "coordinatesAt" < cutoff;
  GET DIAGNOSTICS buyer_addresses = ROW_COUNT;

  UPDATE "ServiceRequest"
  SET latitude = NULL, longitude = NULL, "coordinatesAt" = NULL
  WHERE "coordinatesAt" IS NOT NULL AND "coordinatesAt" < cutoff;
  GET DIAGNOSTICS requests = ROW_COUNT;

  PERFORM set_config('app.bypass_rls', previous, true);
  RETURN QUERY SELECT addresses, locations, orders, buyer_addresses, requests;
END;
$$;
