/**
 * Supporto al registro di audit: calcolo delle differenze fra stato precedente e successivo
 * (spec §4.2: "le modifiche critiche registrano autore, timestamp e diff").
 */

export interface FieldChange {
  readonly from: unknown;
  readonly to: unknown;
}

function normalize(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString();
  if (value === undefined) return null;
  return value;
}

function isEqual(a: unknown, b: unknown): boolean {
  return JSON.stringify(normalize(a)) === JSON.stringify(normalize(b));
}

/** Restituisce solo i campi effettivamente cambiati, fra quelli elencati. */
export function diffFields<T extends object>(
  before: T,
  after: Partial<T>,
  keys: readonly (keyof T & string)[],
): Record<string, FieldChange> {
  const changes: Record<string, FieldChange> = {};
  for (const key of keys) {
    if (!(key in after)) continue;
    const from = before[key];
    const to = after[key];
    if (!isEqual(from, to)) changes[key] = { from: normalize(from), to: normalize(to) };
  }
  return changes;
}

/** Azioni registrate nell'audit log (stringhe stabili: usate anche dalla UI "attività recente"). */
export const AUDIT_ACTIONS = {
  tenantCreated: 'tenant.created',
  tenantUpdated: 'tenant.updated',
  tenantPromoUpdated: 'tenant.promo_updated',
  /** Eliminazione programmata e annullata (ADR-074). */
  tenantDeletionRequested: 'tenant.deletion_requested',
  /** La piattaforma ha sospeso o riattivato la fioreria (ADR-099): il motivo resta nel registro. */
  tenantSuspended: 'tenant.suspended',
  tenantReactivated: 'tenant.reactivated',
  tenantDeletionCancelled: 'tenant.deletion_cancelled',
  /** Dati della fioreria scaricati dal titolare (ADR-079): solo i conteggi nei metadati. */
  tenantDataExported: 'tenant.data_exported',
  locationUpdated: 'location.updated',
  deliverySettingsUpdated: 'delivery_settings.updated',
  deliveryWindowAdded: 'delivery_window.added',
  deliveryWindowRemoved: 'delivery_window.removed',
  /** M4-1: i giorni della settimana di una fascia cambiati (nei metadati i giorni, prima e dopo). */
  deliveryWindowUpdated: 'delivery_window.updated',
  /** M4-1: una chiusura per data aggiunta o tolta (nei metadati le date, mai la nota). */
  deliveryClosureAdded: 'delivery_closure.added',
  deliveryClosureRemoved: 'delivery_closure.removed',
  deliveryDayPlanSaved: 'delivery_day_plan.saved',
  deliveryDayPlanRemoved: 'delivery_day_plan.removed',
  /** Costo di consegna per distanza (ADR-069). */
  deliveryFeeTierAdded: 'delivery_fee_tier.added',
  deliveryFeeTierRemoved: 'delivery_fee_tier.removed',
  memberInvited: 'member.invited',
  invitationRevoked: 'invitation.revoked',
  invitationAccepted: 'invitation.accepted',
  memberRoleChanged: 'member.role_changed',
  memberDeactivated: 'member.deactivated',
  memberReactivated: 'member.reactivated',
  /** Il riassunto del giorno acceso o spento dalla persona (ADR-096), anche dal link dell'email. */
  memberDailySummaryChanged: 'member.daily_summary_changed',
  catalogItemCreated: 'catalog_item.created',
  catalogItemUpdated: 'catalog_item.updated',
  catalogItemArchived: 'catalog_item.archived',
  catalogItemRestored: 'catalog_item.restored',
  /** Tamaños (marketplace M2-1): un tamaño aggiunto (copia o collegato) o tolto dal gruppo. */
  catalogItemSizeAdded: 'catalog_item.size_added',
  catalogItemSizeRemoved: 'catalog_item.size_removed',
  /** M2-2: complementi di un prodotto (nei metadati i nomi del catalogo). */
  catalogItemExtraAdded: 'catalog_item.extra_added',
  catalogItemExtraRemoved: 'catalog_item.extra_removed',
  catalogPhotoAdded: 'catalog_item.photo_added',
  catalogPhotoArchived: 'catalog_item.photo_archived',
  catalogPhotosReordered: 'catalog_item.photos_reordered',
  recipeUpdated: 'recipe.updated',
  recipeLineAdded: 'recipe.line_added',
  recipeLineUpdated: 'recipe.line_updated',
  recipeLineRemoved: 'recipe.line_removed',
  /** Le caselle di una riga (M2-1): «Il cliente sceglie il colore», «Mostra in "Incluye"». */
  recipeLineOptionsUpdated: 'recipe.line_options_updated',
  customerCreated: 'customer.created',
  customerUpdated: 'customer.updated',
  customerArchived: 'customer.archived',
  customerRestored: 'customer.restored',
  /** Un'etichetta aggiunta o tolta a più clienti insieme (ADR-070). */
  customerTagsAdded: 'customer.tags_added',
  customerTagsRemoved: 'customer.tags_removed',
  /** Clienti importati da un file CSV (ADR-070): una voce per import, con i soli conti. */
  customersImported: 'customer.imported',
  customerAddressAdded: 'customer.address_added',
  customerAddressUpdated: 'customer.address_updated',
  customerAddressArchived: 'customer.address_archived',
  customerOccasionAdded: 'customer.occasion_added',
  customerOccasionRemoved: 'customer.occasion_removed',
  /** Il cliente ha tolto il consenso alle promozioni: dal link dell'email o da «Mi cuenta» (M8-1). */
  customerUnsubscribed: 'customer.unsubscribed',
  /**
   * Il cliente ha accettato le promozioni online (M8-1): nel modulo d'ordine, in una richiesta o
   * nella prenotazione di Floral Care. Nei metadati da dove e la versione del testo, mai l'email.
   */
  customerConsentGiven: 'customer.consent_given',
  /** Sconto della promo segnato come usato, o tolto il segno (ADR-048). */
  promoRedeemed: 'promo.redeemed',
  promoRedemptionUndone: 'promo.redemption_undone',
  quoteCreated: 'quote.created',
  quoteUpdated: 'quote.updated',
  quoteLineAdded: 'quote.line_added',
  quoteLineUpdated: 'quote.line_updated',
  quoteLineRemoved: 'quote.line_removed',
  quoteStatusChanged: 'quote.status_changed',
  /** M7-1 «Fiori ogni settimana»: la scheda «Ogni settimana» del preventivo, salvata o tolta. */
  quoteWeeklyPlanSaved: 'quote.weekly_plan_saved',
  quoteWeeklyPlanRemoved: 'quote.weekly_plan_removed',
  /** Accettato dal cliente con il link pubblico (ADR-056), senza utente. */
  quoteAcceptedOnline: 'quote.accepted_online',
  /** Mandato per email al cliente del banco, con il link per accettarlo (ADR-096). */
  quoteEmailed: 'quote.emailed',
  publicLinkCreated: 'public_link.created',
  publicLinkRevoked: 'public_link.revoked',
  orderCreated: 'order.created',
  orderUpdated: 'order.updated',
  orderLineAdded: 'order.line_added',
  orderLineUpdated: 'order.line_updated',
  orderLineRemoved: 'order.line_removed',
  /** Un ingrediente di un ramo cambiato con un sostituto (ADR-081). */
  orderIngredientSubstituted: 'order.ingredient_substituted',
  orderConfirmed: 'order.confirmed',
  orderDiscarded: 'order.discarded',
  orderDiscountChanged: 'order.discount_changed',
  orderAssigned: 'order.assigned',
  orderPhotoAdded: 'order.photo_added',
  orderReceiverRecorded: 'order.receiver_recorded',
  orderStatusChanged: 'order.status_changed',
  orderCancelled: 'order.cancelled',
  /** Ordine del cliente dalla tienda en línea (ADR-067): fatto, accettato, scaduto senza risposta. */
  orderPlacedOnline: 'order.placed_online',
  /** M7-1: l'ordine di una consegna nato dall'abbonamento (dal lavoro di ogni giorno o subito). */
  orderFromSubscription: 'order.from_subscription',
  /** «Togli il codice»: lo sconto del codice della promo tolto da un ordine (M8-1). */
  orderPromoCodeRemoved: 'order.promo_code_removed',
  orderAccepted: 'order.accepted',
  orderExpired: 'order.expired',
  /** Chi compra annulla da "Mis pedidos" un ordine online ancora da accettare. */
  orderCancelledByBuyer: 'order.cancelled_by_buyer',
  orderPaymentRecorded: 'order.payment_recorded',
  orderPaymentReversed: 'order.payment_reversed',
  /** M3-3: il rimborso su un ordine annullato. */
  orderPaymentRefunded: 'order.payment_refunded',
  /** M3-3: la prova di pagamento di chi compra (autore: chi compra), confermata o rifiutata. */
  orderPaymentProofSubmitted: 'order.payment_proof_submitted',
  orderPaymentProofConfirmed: 'order.payment_proof_confirmed',
  orderPaymentProofRejected: 'order.payment_proof_rejected',
  /** M3-3: i contanti segnati da chi consegna, confermati o rifiutati. */
  orderCashCollected: 'order.cash_collected',
  orderCashConfirmed: 'order.cash_confirmed',
  orderCashRejected: 'order.cash_rejected',
  /** Messaggi degli ordini online (M3, ADR-088): la foto tolta da chi gestisce gli ordini. */
  orderMessagePhotoRemoved: 'order.message_photo_removed',
  /** «Avvisa il cliente dei cambi»: il riepilogo dell'ordine mandato a chi l'ha fatto. */
  orderCustomerNotified: 'order.customer_notified',
  /** M3-2: il fiorista chiede a chi compra di confermare i cambi di un ordine da accettare. */
  orderChangeAsked: 'order.change_asked',
  /** Chi compra conferma i cambi (l'ordine è accettato) o dice «No, gracias» (M3-2). */
  orderChangeConfirmed: 'order.change_confirmed',
  orderChangeDeclined: 'order.change_declined',
  /** M8-2: l'opinione di chi compra (autore: chi compra) e la sua cancellazione. */
  orderReviewPublished: 'order.review_published',
  orderReviewDeleted: 'order.review_deleted',
  /** M8-2: la risposta pubblica della fioreria (data o tolta) e la segnalazione a Gardelia. */
  orderReviewReplied: 'order.review_replied',
  orderReviewReplyRemoved: 'order.review_reply_removed',
  orderReviewReported: 'order.review_reported',
  /** M8-2: la decisione di Gardelia su un'opinione segnalata (operazione di piattaforma). */
  orderReviewModerated: 'order.review_moderated',
  /** M8-2: «Ripeti l'ordine», la bozza nuova fatta da un ordine. */
  orderRepeated: 'order.repeated',
  subscriptionAssigned: 'subscription.assigned',
  /** "Mi tienda en línea" (ADR-065). */
  storeUpdated: 'store.updated',
  storePublished: 'store.published',
  storeUnpublished: 'store.unpublished',
  storeImageSet: 'store.image_set',
  storeImageRemoved: 'store.image_removed',
  storeOrdersUpdated: 'store.orders_updated',
  /** M2-2: «Ármalo en ramo» (acceso, prezzo, carta). */
  storeArrangeUpdated: 'store.arrange_updated',
  /** «Disegna il tuo ramo» acceso o spento (M9-1). */
  storeDesignerUpdated: 'store.designer_updated',
  storePoliciesUpdated: 'store.policies_updated',
  /**
   * Marketplace M5 (ADR-089): i servizi della vetrina e le richieste. Nel registro tipi, numeri e
   * motivi pronti, mai i testi della fioreria né quelli di chi compra.
   */
  storefrontServiceSaved: 'storefront_service.saved',
  storefrontServicePublished: 'storefront_service.published',
  storefrontServiceUnpublished: 'storefront_service.unpublished',
  storefrontServiceArchived: 'storefront_service.archived',
  storefrontServicePhotoAdded: 'storefront_service.photo_added',
  storefrontServicePhotoRemoved: 'storefront_service.photo_removed',
  serviceRequestSubmitted: 'service_request.submitted',
  serviceRequestDeclined: 'service_request.declined',
  serviceRequestCancelledByBuyer: 'service_request.cancelled_by_buyer',
  serviceRequestQuoteAccepted: 'service_request.quote_accepted',
  serviceRequestQuoteDeclined: 'service_request.quote_declined',
  serviceRequestClosed: 'service_request.closed',
  // M6-1: la prenotazione di Floral Care (ADR-090).
  careBookingAccepted: 'care_booking.accepted',
  careBookingProposed: 'care_booking.proposed',
  careBookingProposalAccepted: 'care_booking.proposal_accepted',
  careBookingProposalDeclined: 'care_booking.proposal_declined',
  // M6-2: il prezzo nuovo dopo la correzione delle piante.
  carePriceChangeSent: 'care_price_change.sent',
  carePriceChangeAccepted: 'care_price_change.accepted',
  carePriceChangeDeclined: 'care_price_change.declined',
  carePriceChangeWithdrawn: 'care_price_change.withdrawn',
  carePriceChangeApplied: 'care_price_change.applied',
  carePriceChangeKept: 'care_price_change.kept',
  serviceRequestMessagePhotoRemoved: 'service_request.message_photo_removed',
  /** Inventario (ADR-060): prodotti controllati e registri di magazzino. */
  inventoryTrackingStarted: 'inventory.tracking_started',
  inventoryTrackingStopped: 'inventory.tracking_stopped',
  inventoryItemUpdated: 'inventory.item_updated',
  inventoryStockUsed: 'inventory.stock_used',
  inventoryStockWasted: 'inventory.stock_wasted',
  inventoryStockCounted: 'inventory.stock_counted',
  inventoryEntryReversed: 'inventory.entry_reversed',
  /** Compras e proveedores (ADR-061). */
  inventoryPurchaseRecorded: 'inventory.purchase_recorded',
  inventorySupplierCreated: 'inventory.supplier_created',
  inventorySupplierUpdated: 'inventory.supplier_updated',
  inventorySupplierArchived: 'inventory.supplier_archived',
  inventorySupplierRestored: 'inventory.supplier_restored',
  /** Il costo reale (medio) usato come costo del catalogo, con un clic. */
  inventoryRealCostApplied: 'inventory.real_cost_applied',
  /** Apartados con vencimiento (ADR-062). */
  inventoryReservationCreated: 'inventory.reservation_created',
  inventoryReservationExtended: 'inventory.reservation_extended',
  inventoryReservationReleased: 'inventory.reservation_released',
  inventoryReservationUsed: 'inventory.reservation_used',
  /** Un ordine confermato ha cambiato righe o giorno: il suo apartado lo segue (ADR-072). */
  inventoryReservationUpdated: 'inventory.reservation_updated',
  /** "Registrar ramos hechos" (ADR-063): la ricetta × N esce dall'inventario. */
  inventoryBouquetsMade: 'inventory.bouquets_made',
  builderConfigurationCreated: 'builder.configuration_created',
  builderConfigurationUpdated: 'builder.configuration_updated',
  builderConfigurationArchived: 'builder.configuration_archived',
  builderConfigurationRestored: 'builder.configuration_restored',
  builderConfigurationDeleted: 'builder.configuration_deleted',
  /** Foto vera del ramo caricata o tolta da un disegno (ADR-052). */
  builderPhotoAdded: 'builder.photo_added',
  builderPhotoRemoved: 'builder.photo_removed',
  /** «Usa come copertina» o «Torna automatica» su un disegno (ADR-098). */
  builderCoverSet: 'builder.cover_set',
  aiPreviewRequested: 'ai.preview_requested',
  styleReferenceAdded: 'builder.style_reference_added',
  styleReferenceArchived: 'builder.style_reference_archived',
  aiCreditsGranted: 'ai_credits.granted',
  /** Crediti dell'Asistente de plantas comprati dalla fioreria (ADR-085, blocco 6b). */
  assistantCreditsGranted: 'ai_credits.assistant_granted',
  /** La fioreria è stata cancellata davvero (evento di piattaforma, senza dati personali). */
  platformTenantPurged: 'platform.tenant_purged',
  securityTenantAccessDenied: 'security.tenant_access_denied',
  /** Sicurezza del conto (ADR-077): verifica in due passaggi e sessioni. Solo ID, mai codici. */
  securityTwoFactorEnabled: 'security.two_factor_enabled',
  securityTwoFactorDisabled: 'security.two_factor_disabled',
  securityBackupCodesRegenerated: 'security.backup_codes_regenerated',
  securitySessionRevoked: 'security.session_revoked',
  securityOtherSessionsRevoked: 'security.other_sessions_revoked',
  securityCrossTenantAccess: 'security.cross_tenant_access_attempt',
  platformAdminBootstrapped: 'platform.admin_bootstrapped',
  /** Email confermata a mano dall'amministratore (senza email di conferma, ADR-050). */
  platformUserEmailConfirmed: 'platform.user_email_confirmed',
  /** Chi compra ha eliminato il suo conto cliente (diritto di cancellazione, ADR-068). */
  platformBuyerAccountDeleted: 'platform.buyer_account_deleted',
  /** Verifica in due passaggi tolta dall'amministratore a chi ha perso telefono e codici (ADR-077). */
  platformTwoFactorReset: 'platform.two_factor_reset',
  /** Persona aggiunta al team dall'amministratore della piattaforma (ADR-050). */
  memberAddedByPlatform: 'member.added_by_platform',
  /** Pannello della piattaforma (ADR-099): persona sospesa o riattivata, interruttori. */
  platformUserSuspended: 'platform.user_suspended',
  platformUserReactivated: 'platform.user_reactivated',
  platformSwitchChanged: 'platform.switch_changed',
  /** Aperta la scheda di una fioreria o di una persona (accesso ai dati tracciato, solo ID). */
  platformTenantViewed: 'platform.tenant_viewed',
  platformPersonViewed: 'platform.person_viewed',
  /** Chi non è amministratore ha provato ad aprire il pannello. */
  securityPlatformAccessDenied: 'security.platform_access_denied',
  /** Codice dell'app sbagliato su una modifica del pannello (conta per il blocco dei 15 minuti). */
  securityPlatformStepUpFailed: 'security.platform_step_up_failed',
  /** Floral Care (ADR-075): offerta, servizi, fasce, contratti, piante e visite. */
  careSettingsUpdated: 'care.settings_updated',
  careServiceCreated: 'care.service_created',
  careServiceUpdated: 'care.service_updated',
  careServiceArchived: 'care.service_archived',
  careTravelTierAdded: 'care.travel_tier_added',
  careTravelTierRemoved: 'care.travel_tier_removed',
  careSlotCreated: 'care.slot_created',
  careSlotUpdated: 'care.slot_updated',
  careSlotArchived: 'care.slot_archived',
  carePlantAdded: 'care.plant_added',
  carePlantUpdated: 'care.plant_updated',
  carePlantRemoved: 'care.plant_removed',
  careVisitsGenerated: 'care.visits_generated',
  careVisitDone: 'care.visit_done',
  careVisitNotDone: 'care.visit_not_done',
  careVisitAssigned: 'care.visit_assigned',
  careVisitMoved: 'care.visit_moved',
  careVisitCancelled: 'care.visit_cancelled',
  /** La visita dal telefono (ADR-078): iniziata, una foto tolta, avvisi per chi gestisce. */
  careVisitStarted: 'care.visit_started',
  careVisitPhotoRemoved: 'care.visit_photo_removed',
  careFollowUpCreated: 'care.follow_up_created',
  careFollowUpResolved: 'care.follow_up_resolved',
  /** Il lavoro giornaliero ha cancellato le foto di un contratto finito da 30 giorni. */
  carePhotosDeleted: 'care.photos_deleted',
  /** Blocco 2b (ADR-078): visita extra, cotización dal contratto, piante di temporada al ritiro. */
  careExtraVisitCreated: 'care.extra_visit_created',
  careQuoteCreated: 'care.quote_created',
  careSeasonalPlantsArchived: 'care.seasonal_plants_archived',
  /**
   * Cargos e pagamenti dei contratti (ADR-082). Nei metadati numeri e importi, mai la referencia,
   * la nota o i nomi.
   */
  careChargeIssued: 'care.charge_issued',
  carePaymentRecorded: 'care.payment_recorded',
  carePaymentReversed: 'care.payment_reversed',
  carePaymentRefunded: 'care.payment_refunded',
  /**
   * Blocco 3b: l'incasso segnato alla visita ("por registrar"), confermato o rifiutato, e gli
   * ajustes per il cargo dopo. Mai la nota, il motivo del rifiuto o quello dell'ajuste.
   */
  carePaymentSubmitted: 'care.payment_submitted',
  carePaymentConfirmed: 'care.payment_confirmed',
  carePaymentRejected: 'care.payment_rejected',
  careAdjustmentAdded: 'care.adjustment_added',
  careAdjustmentRemoved: 'care.adjustment_removed',
  /** Blocco 4 (ADR-083): giorni bloccati, visite spostate o cancellate insieme, persona cambiata. */
  careBlockCreated: 'care.block_created',
  careBlockRemoved: 'care.block_removed',
  careVisitsReassigned: 'care.visits_reassigned',
  /**
   * Blocco 5a (ADR-084): la pagina del cliente. Invito, accesso dato o tolto, data cambiata dal
   * cliente (attore = la persona, `source: 'portal'`). Mai l'email nei metadati.
   */
  carePortalInvited: 'care.portal_invited',
  carePortalInviteRevoked: 'care.portal_invite_revoked',
  carePortalAccessGranted: 'care.portal_access_granted',
  carePortalAccessRevoked: 'care.portal_access_revoked',
  careVisitMovedByCustomer: 'care.visit_moved_by_customer',
  /** Blocco 5b (ADR-084): la fioreria toglie la foto di un messaggio (il file si cancella). */
  careMessagePhotoRemoved: 'care.message_photo_removed',
  /**
   * Asistente de plantas (ADR-085, blocco 6b): la fioreria dà crediti a un contratto (costano soldi
   * alla fioreria). Le consultas del cliente non vanno nel registro della fioreria: i testi sono
   * suoi, la fioreria vede solo quante.
   */
  careAssistantCreditsGiven: 'care.assistant_credits_given',
  /**
   * M6-3: l'offerta dell'assistente ai clienti (domande al mese, canone, pacchetto) e le domande
   * del mese date a un contratto dal saldo della fioreria.
   */
  careAssistantOfferUpdated: 'care.assistant_offer_updated',
  careAssistantMonthlyGiven: 'care.assistant_monthly_given',
  /** M6-3b: il cliente chiede il pacchetto (autore la persona del portale); mai il motivo. */
  careAssistantPackRequested: 'care.assistant_pack_requested',
  careAssistantPackApproved: 'care.assistant_pack_approved',
  careAssistantPackDeclined: 'care.assistant_pack_declined',
  careAssistantPackCancelled: 'care.assistant_pack_cancelled',
  /**
   * Contratti con i clienti (CustomerSubscription): `customer_subscription.*`, da non confondere con
   * `subscription.assigned`, il piano della fioreria su Gardelia.
   */
  subscriptionCreated: 'customer_subscription.created',
  subscriptionUpdated: 'customer_subscription.updated',
  subscriptionConfirmed: 'customer_subscription.confirmed',
  subscriptionScheduleChanged: 'customer_subscription.schedule_changed',
  /** M6-2b «Aggiungi date»: le visite nuove di un contratto a date. */
  subscriptionDatesAdded: 'customer_subscription.dates_added',
  /** M6-3: l'assistente acceso o tolto su un contratto confermato (con l'avviso al cliente). */
  subscriptionAssistantEnabled: 'customer_subscription.assistant_enabled',
  subscriptionAssistantDisabled: 'customer_subscription.assistant_disabled',
  subscriptionEnded: 'customer_subscription.ended',
  /** Prezzo ricalcolato su piante, servizi e tariffe attuali (nuova versione del prezzo). */
  subscriptionRepriced: 'customer_subscription.repriced',
  /** Bozza mai confermata messa da parte. */
  subscriptionDiscarded: 'customer_subscription.discarded',
  /**
   * M7-1 «Fiori ogni settimana»: l'abbonamento di consegne (tipo `DELIVERY`), creato dal preventivo
   * accettato; una consegna saltata (da chi compra o dalla fioreria) o rimessa; la consegna che salta
   * per il giorno chiuso (il lavoro di ogni giorno, senza autore); la fine decisa da qualcuno o
   * arrivata da sola (durata finita, conto eliminato). Mai indirizzi, telefoni o note.
   */
  deliverySubscriptionCreated: 'customer_subscription.delivery_created',
  deliverySubscriptionSkipped: 'customer_subscription.delivery_skipped',
  deliverySubscriptionSkipUndone: 'customer_subscription.delivery_skip_undone',
  deliverySubscriptionClosedDay: 'customer_subscription.delivery_closed_day',
  deliverySubscriptionEnded: 'customer_subscription.delivery_ended',
  deliverySubscriptionFinished: 'customer_subscription.delivery_finished',
  /**
   * M7-2: la pausa (messa, ripresa o annullata prima di cominciare: da chi compra o dalla fioreria)
   * e il cambio della fioreria (mandato a chi compra, applicato, ritirato, accettato o rifiutato da
   * chi compra, il «no» tenuto com'era). Numeri, giorni e totali: mai testi, motivi o indirizzi.
   */
  deliverySubscriptionPaused: 'customer_subscription.delivery_paused',
  deliverySubscriptionResumed: 'customer_subscription.delivery_resumed',
  deliverySubscriptionChangeSent: 'customer_subscription.delivery_change_sent',
  deliverySubscriptionChangeApplied: 'customer_subscription.delivery_change_applied',
  deliverySubscriptionChangeWithdrawn: 'customer_subscription.delivery_change_withdrawn',
  deliverySubscriptionChangeAccepted: 'customer_subscription.delivery_change_accepted',
  deliverySubscriptionChangeDeclined: 'customer_subscription.delivery_change_declined',
  deliverySubscriptionChangeKept: 'customer_subscription.delivery_change_kept',
  /**
   * ADR-097: la pausa di un contratto di Floral Care, messa dalla fioreria; ripresa o annullata
   * prima di cominciare. Giorni e numero di visite annullate o tornate: mai testi.
   */
  carePaused: 'customer_subscription.care_paused',
  careResumed: 'customer_subscription.care_resumed',
} as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[keyof typeof AUDIT_ACTIONS];
