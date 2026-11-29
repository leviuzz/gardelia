-- Marketplace M6-2b «Date scelte a mano» (ADR-090, ADR-075): la frequenza nuova. Postgres vuole
-- il valore nuovo di un enum in una migrazione sua, prima di usarlo (CHECK e funzioni della
-- migrazione dopo, `care_custom_dates`).

-- AlterEnum
ALTER TYPE "CareFrequency" ADD VALUE 'CUSTOM';
