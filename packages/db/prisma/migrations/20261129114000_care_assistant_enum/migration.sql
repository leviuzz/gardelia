-- M6-3 «Assistente col prezzo del fiorista» (ADR-085, ADR-090): i valori nuovi degli enum, da soli
-- in questa migrazione (Postgres non usa un valore nuovo nella transazione che lo aggiunge).
--  - `MONTHLY`: le domande comprese di un mese, date dal saldo della fioreria con il canone;
--  - `PACK`: un pacchetto chiesto dal cliente e approvato dalla fioreria (M6-3b);
--  - `ASSISTANT`: la riga dell'addebito con il canone o il pacchetto.

ALTER TYPE "AssistantCreditKind" ADD VALUE 'MONTHLY';
ALTER TYPE "AssistantCreditKind" ADD VALUE 'PACK';

ALTER TYPE "CareChargeLineKind" ADD VALUE 'ASSISTANT';
