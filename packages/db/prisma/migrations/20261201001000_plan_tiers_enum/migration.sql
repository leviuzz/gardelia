-- Livelli del piano (D-23, ADR-102): BASIC diventa ESSENTIAL (Esencial), PLUS diventa PROFESSIONAL
-- (Profesional), e arriva PREMIUM. RENAME VALUE tiene gli abbonamenti già assegnati e le loro righe;
-- il valore nuovo si usa solo dalla migrazione dopo (Postgres non lo lascia usare nella stessa
-- transazione che lo aggiunge).

ALTER TYPE "PlanCode" RENAME VALUE 'BASIC' TO 'ESSENTIAL';
ALTER TYPE "PlanCode" RENAME VALUE 'PLUS' TO 'PROFESSIONAL';
ALTER TYPE "PlanCode" ADD VALUE 'PREMIUM';
