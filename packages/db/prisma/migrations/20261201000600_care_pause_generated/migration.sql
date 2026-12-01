-- ADR-097 (revisione): fin dove le visite di Floral Care erano già create quando la pausa è nata
-- (`CustomerSubscription.generatedUntil` in quel momento). «Riprendi» rigenera solo i giorni dopo:
-- quelli prima esistevano già (annullati dalla pausa, che li rimette da sé). Così una pausa messa
-- dopo un cambio di calendario che parte più avanti non crea le visite del calendario nuovo prima
-- del suo giorno. Vuota per le pause delle consegne (M7-2) e per quelle di prima (si rigenera dal
-- giorno della ripresa, come prima).
ALTER TABLE "CustomerSubscriptionPause" ADD COLUMN "careGeneratedUntil" DATE;
