-- La pausa dei contratti di Floral Care (ADR-097): le visite dei giorni di pausa si annullano con il
-- motivo PAUSE e, se l'addebito del mese le aveva già contate, tornano come credito PAUSE. Solo i
-- valori nuovi: Postgres non li lascia usare prima del commit, quindi la chiave delle visite che li
-- nomina sta nella migrazione dopo.

-- AlterEnum
ALTER TYPE "CareVisitCancelReason" ADD VALUE 'PAUSE';

-- AlterEnum
ALTER TYPE "CareCreditReason" ADD VALUE 'PAUSE';
