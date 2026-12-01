/**
 * Errori applicativi tipizzati. I servizi lanciano solo questi (o errori inattesi);
 * il livello web li traduce in risposte/messaggi senza esporre dettagli interni.
 */
import type { FeatureEntitlement, FieldErrors } from '@floral/domain';

export abstract class AppError extends Error {
  abstract readonly code: 'not_found' | 'forbidden' | 'validation' | 'conflict' | 'plan_required';
}

/** Risorsa inesistente O appartenente a un altro tenant (indistinguibili per chi chiama). */
export class NotFoundError extends AppError {
  readonly code = 'not_found' as const;
  constructor(readonly entity: string) {
    super(`${entity} non trovato`);
    this.name = 'NotFoundError';
  }
}

export class ForbiddenError extends AppError {
  readonly code = 'forbidden' as const;
  constructor(readonly reason: string) {
    super(`Operazione non consentita: ${reason}`);
    this.name = 'ForbiddenError';
  }
}

export class ValidationError extends AppError {
  readonly code = 'validation' as const;
  constructor(readonly fieldErrors: FieldErrors) {
    super('Dati non validi');
    this.name = 'ValidationError';
  }
}

export type ConflictReason =
  | 'sku_taken'
  // Tamaños dei prodotti (marketplace M2-1, ADR-091).
  | 'catalog_size_not_allowed'
  | 'catalog_size_main_archived'
  | 'catalog_size_group_full'
  | 'catalog_size_not_linkable'
  | 'catalog_size_label_taken'
  // Colori a scelta nella ricetta (M2-1).
  | 'recipe_color_needs_colors'
  | 'recipe_color_choices_full'
  // Complementi di un prodotto (M2-2).
  | 'catalog_extra_on_size'
  | 'catalog_extra_not_allowed'
  | 'catalog_extra_self'
  | 'catalog_extra_not_extra'
  | 'catalog_extra_already'
  | 'catalog_extra_full'
  // «Disegna il tuo ramo» (marketplace M9-1).
  | 'designer_needs_orders'
  | 'designer_offered_limit'
  | 'last_owner'
  | 'already_member'
  // Livelli del piano (ADR-102): utenti del livello finiti; un cambio che toglierebbe Floral Care
  // con contratti di Floral Care o abbonamenti «Fiori ogni settimana» attivi.
  | 'team_full'
  | 'plan_change_care_contracts'
  | 'plan_change_delivery_subscriptions'
  | 'ingredient_already_in_recipe'
  | 'recipe_line_limit'
  | 'not_a_bouquet'
  | 'self_change'
  | 'invitation_not_pending'
  | 'invitation_expired'
  | 'tenant_limit_reached'
  | 'slug_unavailable'
  | 'occasion_limit'
  | 'quote_not_editable'
  | 'quote_line_limit'
  | 'quote_empty'
  /** Una bozza con la data «Valido fino al» già passata non si invia (scadrebbe subito). */
  | 'quote_valid_until_passed'
  /** ADR-096: il preventivo per email al cliente del banco. */
  | 'quote_email_unavailable'
  | 'quote_email_no_address'
  | 'quote_email_limit'
  | 'quote_email_too_soon'
  | 'quote_email_failed'
  | 'invalid_status_transition'
  | 'builder_configuration_archived'
  | 'builder_configuration_outdated'
  | 'builder_configuration_in_use'
  // Copertina del disegno (ADR-098): la foto vera non c'è; l'immagine non è della composizione di oggi.
  | 'builder_cover_no_photo'
  | 'builder_cover_outdated'
  | 'ai_preview_in_progress'
  | 'ai_unavailable'
  /** Pannello della piattaforma (ADR-099): le immagini con l'IA sono in pausa. */
  | 'ai_paused'
  | 'ai_quota_exhausted'
  | 'ai_budget_reached'
  | 'cutout_unavailable'
  | 'cutout_retry_limit'
  | 'preview_retry_limit'
  | 'promo_not_sent'
  | 'promo_already_used'
  /** M8-1: il codice è in un ordine online non annullato (lo usa l'ordine, non il banco). */
  | 'promo_in_order'
  | 'platform_admin_exists'
  | 'quote_not_accepted'
  | 'quote_already_ordered'
  | 'order_not_editable'
  | 'order_closed'
  | 'payment_already_reversed'
  /** M3-3: rimborsi, storni, prove di pagamento e contanti. */
  | 'payment_not_reversible'
  | 'reversal_below_zero'
  | 'refund_not_cancelled'
  | 'refund_nothing_paid'
  | 'order_not_payable'
  | 'order_nothing_to_pay'
  | 'payment_proofs_pending_limit'
  | 'money_already_reviewed'
  | 'cash_collection_pending'
  | 'order_not_confirmed'
  | 'order_empty'
  | 'order_lines_locked'
  /** M8-1: lo sconto di un ordine con il codice della promo lo decide il codice. */
  | 'order_has_promo_code'
  /**
   * M8-2: l'opinione di chi compra (ordine non consegnato, finestra dei 30 giorni chiusa, già
   * scritta, nascosta da Gardelia) e la segnalazione della fioreria (una volta sola).
   */
  | 'review_not_delivered'
  | 'review_window_closed'
  | 'review_exists'
  | 'review_hidden'
  /** M7-1: di un abbonamento si dà un'opinione sola, sulla prima consegna. */
  | 'review_subscription_later'
  /**
   * M7-1 «Fiori ogni settimana»: un preventivo che si ripete diventa un abbonamento, non un ordine;
   * il suo piano si ricontrolla prima di inviarlo (data passata, giorno chiuso, fascia cambiata).
   */
  | 'quote_is_weekly'
  | 'quote_weekly_plan_outdated'
  /** Un preventivo di Floral Care (un extra del contratto) non si ripete ogni settimana. */
  | 'quote_weekly_care_quote'
  /**
   * M7-1: l'abbonamento nasce solo da un preventivo accettato con il piano della settimana, una
   * volta sola, per un cliente attivo; salti, «Annulla il salto» e la fine valgono su un abbonamento
   * attivo e su una consegna in programma (non passata, senza il suo ordine).
   */
  | 'quote_not_weekly'
  | 'delivery_subscription_customer_archived'
  | 'delivery_subscription_closed'
  | 'subscription_delivery_not_scheduled'
  | 'subscription_delivery_ordered'
  | 'subscription_delivery_skipped'
  | 'subscription_delivery_not_skipped'
  /**
   * M7-1, chi compra: salta o rimette fino a 3 giorni prima, non salta un giorno chiuso, rimette
   * solo un salto suo.
   */
  | 'subscription_delivery_too_late'
  | 'subscription_delivery_closed_day'
  /** M7-2: quella consegna è in pausa (si toglie la pausa, non si salta). */
  | 'subscription_delivery_paused'
  | 'subscription_skip_not_yours'
  /** M7-1: un cliente o un indirizzo con un abbonamento di consegne aperto non si archiviano. */
  | 'customer_has_subscription'
  | 'address_has_subscription'
  /**
   * M7-2: una pausa alla volta (in corso o in programma), e da riprendere ce ne vuole una; il cambio
   * della fioreria: qualcosa da cambiare, almeno una voce, uno in attesa alla volta, la risposta e il
   * ritiro solo su quello in attesa (con la versione di quando è partito), «Tieni com'era» solo su
   * un «no» da gestire.
   */
  | 'subscription_pause_exists'
  | 'subscription_pause_none'
  | 'subscription_change_nothing'
  | 'subscription_change_no_lines'
  | 'subscription_change_too_many_lines'
  | 'subscription_change_amount_too_large'
  | 'subscription_change_pending'
  | 'subscription_change_outdated'
  | 'subscription_change_not_pending'
  | 'subscription_change_not_declined'
  // La fioreria non risponde a un'opinione nascosta da Gardelia (revisione di M8).
  | 'review_hidden_reply'
  | 'review_already_reported'
  /** M8-2: «Ripeti l'ordine» per un cliente archiviato, o senza niente da ripetere. */
  | 'repeat_customer_archived'
  | 'repeat_nothing'
  | 'order_line_limit'
  | 'order_total_below_paid'
  | 'delivery_window_exists'
  | 'delivery_window_limit'
  /** Costo per distanza (ADR-069): stessa distanza già presente, troppe fasce. */
  | 'delivery_fee_tier_exists'
  | 'delivery_fee_tier_limit'
  /** M4-1: troppe chiusure future (`DELIVERY_CLOSURE_LIMITS.upcoming`). */
  | 'delivery_closure_limit'
  | 'delivery_day_plan_limit'
  /** M4-1: «Accetta» o «Confirmar cambios» dopo la scadenza: l'ordine si è appena annullato. */
  | 'order_expired'
  | 'public_link_unavailable'
  | 'order_not_delivery'
  | 'order_not_ready'
  | 'order_not_handed_over'
  | 'inventory_insufficient_stock'
  | 'inventory_item_archived'
  | 'inventory_already_tracked'
  | 'inventory_entry_not_reversible'
  | 'inventory_entry_already_reversed'
  | 'inventory_no_real_cost'
  /** Apartado già usato o liberato (ADR-062). */
  | 'inventory_reservation_closed'
  /** Apartado di un ordine (ADR-072): lo usa e lo libera l'ordine, non la scheda dell'apartado. */
  | 'inventory_reservation_order'
  /** "Registrar ramos hechos" su un ramo senza ricetta (ADR-063). */
  | 'inventory_bouquet_without_recipe'
  /** Import di clienti da CSV (ADR-070): bozza già importata o annullata; niente di nuovo da importare. */
  | 'customers_import_closed'
  | 'customers_import_nothing'
  /** "Mi tienda en línea" (ADR-065): cosa manca per pubblicare. */
  | 'store_needs_items'
  | 'store_needs_contact'
  /** Ordini online (ADR-067): per riceverli serve un modo di pagare. */
  | 'store_needs_payment'
  /** Vetrina (M1): al massimo 8 prodotti in evidenza e 500 online; in evidenza solo se online. */
  | 'store_featured_limit'
  | 'store_featured_not_online'
  | 'store_online_limit'
  /** Chi compra: la tienda non riceve ordini, o ne ha già troppi in attesa da questa persona. */
  | 'checkout_closed'
  | 'checkout_pending_limit'
  /** La fioreria: l'ordine online non è (più) da accettare, o il suo giorno è già passato. */
  | 'order_not_pending'
  | 'order_date_passed'
  | 'order_free_delivery_unconfirmed'
  /** Un ordine "Por aceptar" si conferma solo con "Aceptar pedido" (che lo scrive al cliente). */
  | 'order_needs_acceptance'
  /** "Listo": i materiali dell'ordine non bastano nell'inventario (ADR-071). */
  | 'order_inventory_shortage'
  /** Sostituto (ADR-081): il ramo è già fatto o il pedido è chiuso; il ramo non ammette cambi. */
  | 'order_not_substitutable'
  | 'substitution_not_allowed'
  /** Floral Care (ADR-075): l'offerta non è ancora salvata. */
  | 'care_not_configured'
  /** Servizi, fasce e fasce di distanza: troppi, o uguali a uno che c'è già. */
  | 'care_service_limit'
  | 'care_service_exists'
  | 'care_slot_limit'
  | 'care_slot_exists'
  /** Il giorno di una fascia con contratti o visite non si cambia: se ne crea un'altra. */
  | 'care_slot_in_use'
  | 'care_travel_tier_exists'
  | 'care_travel_tier_limit'
  /** Il contratto non è nello stato giusto per questo passo (bozza, attivo, finito). */
  | 'care_contract_not_editable'
  /** ADR-097: una pausa alla volta; «Riprendi» senza una pausa in corso o in programma. */
  | 'care_pause_exists'
  | 'care_pause_extra_visit'
  | 'care_pause_schedule'
  | 'care_pause_none'
  | 'care_contract_not_custom'
  | 'care_draft_date_past'
  | 'care_no_dates'
  /** Cliente archiviato: niente contratti nuovi. */
  | 'care_customer_archived'
  /** Conferma: servono piante, e fasce e frequenza ancora offerte. */
  | 'care_no_plants'
  | 'care_schedule_outdated'
  /** Sede oltre il raggio: il fiorista deve dire che va lo stesso. */
  | 'care_out_of_range'
  // M6-1: la prenotazione di Floral Care dalla vetrina (ADR-090).
  | 'care_booking_slot_unavailable'
  | 'care_booking_date_unavailable'
  | 'care_booking_price_changed'
  | 'care_booking_assistant_unavailable'
  | 'care_booking_proposal_declined'
  | 'care_booking_proposal_changed'
  | 'care_booking_not_open'
  | 'care_booking_use_accept'
  // M6-2a: il prezzo nuovo dopo aver corretto le piante (ADR-090).
  | 'care_price_unchanged'
  | 'care_price_change_pending'
  | 'care_price_change_no_portal'
  | 'care_price_change_not_pending'
  | 'care_price_change_not_declined'
  | 'care_price_change_accepted'
  | 'care_booking_start_passed'
  | 'care_booking_no_address'
  | 'care_plant_limit'
  /** Visite: fascia senza posto, visita già chiusa, visita di un giorno che non è arrivato. */
  | 'care_slot_full'
  | 'care_visit_closed'
  | 'care_visit_future'
  /** La visita dal telefono (ADR-078): i passi si registrano solo a visita in corso. */
  | 'care_visit_not_in_progress'
  /** "Terminar visita": ogni pianta deve avere il suo stato ("Todas bien" lo fa in un tocco). */
  | 'care_plants_unmarked'
  /** "Terminar visita": i materiali non bastano nell'inventario (si conferma e si registra). */
  | 'care_visit_inventory_shortage'
  /** Troppe foto, materiali o avvisi in una visita. */
  | 'care_photo_limit'
  | 'care_material_limit'
  | 'care_follow_up_limit'
  /** La foto non si può più togliere da chi fa la visita (visita chiusa: solo chi gestisce). */
  | 'care_photo_locked'
  /** "Reintentar": l'email è già partita, o ha finito i tentativi, o non c'è niente da mandare. */
  | 'care_email_not_retryable'
  /** L'avviso è già stato risolto (da qualcun altro, o in un altro modo). */
  | 'care_follow_up_resolved'
  /**
   * Cargos (ADR-082): un movimento che non si annulla (è uno storno, o è "por registrar"), una
   * devolución su un cargo che non è a favore del cliente, un cargo con importi fuori misura.
   */
  | 'care_payment_not_reversible'
  | 'care_charge_not_in_favor'
  | 'care_charge_too_large'
  /**
   * Blocco 3b: la visita non è in corso né fatta (niente incasso), c'è già un incasso "por
   * registrar" per la visita, l'incasso è già stato confermato o rifiutato, l'ajuste è già in un
   * cargo, la visita mancata ha già la sua visita di recupero.
   */
  | 'care_collection_not_open'
  | 'care_collection_pending'
  | 'care_payment_not_pending'
  | 'care_adjustment_in_charge'
  | 'care_visit_already_recovered'
  /**
   * Blocco 4 (ADR-083): le visite toccate sono cambiate dopo l'anteprima (si rivede), troppe
   * visite in un blocco solo, troppi blocchi attivi.
   */
  | 'care_block_changed'
  | 'care_block_too_many_visits'
  | 'care_block_limit'
  /**
   * Blocco 5a (ADR-084), la pagina del cliente: contratto non aperto, cliente archiviato, troppi
   * inviti o persone, invito già usato o revocato, scaduto, per un'altra email; dal portale, una
   * visita che non si può più cambiare.
   */
  | 'care_portal_contract_not_open'
  | 'care_portal_customer_archived'
  | 'care_portal_invite_limit'
  | 'care_portal_invite_not_pending'
  | 'care_portal_invite_expired'
  | 'care_portal_email_mismatch'
  | 'care_portal_move_not_allowed'
  | 'care_portal_move_notice'
  /**
   * Messaggi di Floral Care (ADR-084): il contratto non è più attivo né in pausa; troppi messaggi
   * oggi dalla stessa persona sullo stesso contratto.
   */
  | 'care_message_closed'
  | 'care_message_daily_limit'
  // Asistente de plantas (ADR-085): testi in `assistant.conflict.*`.
  | 'assistant_unavailable'
  /** Pannello della piattaforma (ADR-099): l'assistente è in pausa (i crediti non cambiano). */
  | 'assistant_paused'
  | 'assistant_daily_limit'
  | 'assistant_budget_reached'
  | 'assistant_photo_unusable'
  | 'assistant_case_full'
  | 'assistant_failed'
  /** Blocco 6b: crediti del contratto finiti, della fioreria insufficienti, contratto chiuso. */
  | 'assistant_no_credits'
  | 'assistant_shop_credits'
  | 'assistant_contract_closed'
  /** M6-3: la fioreria non offre (più) l'assistente ai clienti, o l'assistente è spento. */
  | 'assistant_not_offered'
  | 'assistant_pack_unavailable'
  | 'assistant_pack_pending'
  | 'assistant_pack_not_pending'
  | 'assistant_nothing_to_send'
  /**
   * Messaggi degli ordini online (M3, ADR-088): il filo è chiuso (7 giorni dopo la chiusura
   * dell'ordine, o l'ordine non ne ha); troppi messaggi oggi da chi compra sullo stesso ordine.
   */
  | 'order_message_closed'
  | 'order_message_daily_limit'
  /** «Pedir de nuevo» su un ordine ancora aperto o di un negozio che non prende ordini online. */
  | 'order_not_reorderable'
  /** «Avvisa il cliente dei cambi» su un ordine che non è online, non accettato o già chiuso. */
  | 'order_not_notifiable'
  /**
   * Cambi da confermare (M3-2): niente da chiedere; si aspetta già la risposta; ci sono cambi da far
   * confermare prima di accettare; chi compra ha eliminato il conto e non può rispondere.
   */
  | 'order_change_nothing'
  | 'order_change_waiting'
  | 'order_change_needs_confirmation'
  | 'order_change_no_buyer'
  /** Chi compra risponde a una richiesta non più valida, o col giorno già passato. */
  | 'order_change_outdated'
  | 'order_change_date_passed'
  /** Domande «sì / no» (M3-2): la risposta c'è già. */
  | 'order_question_answered'
  /**
   * Servizi in vetrina e richieste (M5, ADR-089): troppi servizi della fioreria; un predefinito non
   * si archivia (si spegne); Floral Care senza l'offerta pronta; servizio non più in vetrina;
   * troppe richieste aperte di chi compra; data fuori dai limiti; richiesta non più aperta.
   */
  | 'storefront_services_limit'
  | 'storefront_service_preset'
  | 'service_care_not_ready'
  | 'service_weekly_not_included'
  | 'service_unavailable'
  | 'service_requests_open_limit'
  | 'service_date_too_soon'
  | 'service_date_too_far'
  | 'service_request_closed'
  /**
   * M5-2: il preventivo della richiesta non si può accettare o rifiutare (non inviato, cambiato dopo
   * che chi compra l'ha aperto, scaduto); il filo della richiesta è chiuso; manca il cliente del CRM
   * (archiviato) per preparare il preventivo; Floral Care non è nel piano o la richiesta non è di
   * Floral Care.
   */
  | 'service_quote_unavailable'
  | 'service_quote_changed'
  | 'service_quote_expired'
  | 'service_request_message_closed'
  | 'service_request_message_daily_limit'
  | 'service_request_no_customer'
  | 'service_request_not_care'
  /** "Eliminar florería" con ordini ancora da consegnare o ritirare (ADR-074). */
  | 'tenant_deletion_open_orders'
  /** M7-1: abbonamenti di consegne attivi, da terminare prima. */
  | 'tenant_deletion_open_subscriptions'
  /**
   * Pannello della piattaforma (ADR-099): si sospende solo una fioreria attiva e si riattiva solo una
   * sospesa; chi è titolare di una fioreria sospesa non ne apre un'altra.
   */
  | 'tenant_not_active'
  | 'tenant_not_suspended'
  | 'tenant_owner_suspended'
  /**
   * Il pannello non agisce su sé stessi né su un altro amministratore; una persona si sospende solo
   * se attiva e si riattiva solo se sospesa.
   */
  | 'platform_person_self'
  | 'platform_person_admin'
  | 'platform_person_not_active'
  | 'platform_person_not_suspended'
  | 'session_is_current';

export class ConflictError extends AppError {
  readonly code = 'conflict' as const;
  constructor(readonly reason: ConflictReason) {
    super(`Conflitto: ${reason}`);
    this.name = 'ConflictError';
  }
}

/**
 * La funzione non è inclusa nel piano della fioreria [BILL-01]. Distinto da ForbiddenError:
 * il ruolo è sufficiente, manca il piano (la UI propone l'upgrade invece di un divieto).
 */
export class PlanRequiredError extends AppError {
  readonly code = 'plan_required' as const;
  constructor(readonly feature: FeatureEntitlement) {
    super(`Funzione non inclusa nel piano: ${feature}`);
    this.name = 'PlanRequiredError';
  }
}

export function isAppError(error: unknown): error is AppError {
  return error instanceof AppError;
}
