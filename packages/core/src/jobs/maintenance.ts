/**
 * Manutenzione giornaliera della piattaforma (fase 0): porta a EXPIRED i preventivi inviati oltre
 * la validità e gli inviti scaduti, in tutte le fiorerie, con la funzione SQL `app_expire_overdue`
 * (migrazione `expire_overdue`); cancella le coordinate avute da Google da più di 30 giorni
 * (`app_purge_place_coordinates`, regole di Google Places, ADR-059); chiude le bozze di import di
 * clienti dimenticate da più di un giorno e ne cancella il file (`app_close_stale_customer_imports`,
 * ADR-070); annulla gli ordini online che nessuna fioreria ha accettato in tempo e lo scrive a chi
 * compra (ADR-067); cancella le foto dei messaggi e delle prove di pagamento degli ordini 30 giorni
 * dopo la chiusura (M3); chiede «¿Cómo te fue?» il giorno dopo la consegna (M8-2); crea gli ordini
 * della settimana degli abbonamenti di consegne e chiude quelli finiti (M7-1); manda il riassunto
 * del giorno alla squadra (ADR-096); emette i cargos
 * del mese di Floral Care (ADR-082), allunga le visite, chiude i contratti finiti (ADR-075), ne
 * cancella le foto 30 giorni dopo e riprova i resoconti rimasti indietro (ADR-078). Le pagine
 * mostrano già lo stato effettivo calcolato in lettura: questo lavoro rende il dato salvato coerente
 * (filtri, report, esportazioni).
 *
 * La chiamano Vercel Cron (una volta al giorno alle 9 del Messico, `/api/internal/maintenance`,
 * insieme alla promo delle date speciali) e, fuori da Vercel, il ciclo nel processo del server. È
 * idempotente: una seconda esecuzione non trova nulla.
 */
import { getDb } from '@floral/db';
import { logger } from '../logger';
import { expireUnacceptedOrders, remindPendingOrders } from '../marketplace-orders';
import { purgeOrderMessagePhotos } from '../services/order-messages';
import { purgeOrderPaymentProofPhotos } from '../services/order-money';
import { purgeServiceRequestMessagePhotos } from '../services/service-request-messages';
import { purgeServiceRequestPhotos } from '../services/service-requests';
import { purgeDeletedTenants } from '../services/tenant-deletion';
import type { OrderMailDeps } from '../order-mail';
import { refreshStoreCoordinates } from '../public-directory';
import { closeStaleCustomerImports } from '../services/customer-import';
import { runCareMaintenance } from './care';
import { sendDailySummaries } from './daily-summary';
import { runDeliverySubscriptions } from './delivery-subscriptions';
import { checkPlatformHealth } from './platform-health';
import { askForOrderReviews } from './review-ask';

export interface MaintenanceResult {
  readonly quotesExpired: number;
  readonly invitationsExpired: number;
  /** Indirizzi, sedi e ordini di cui si sono cancellate le coordinate scadute. */
  readonly coordinatesPurged: number;
  /** Tiendas pubblicate con le coordinate richieste di nuovo a Google (ADR-066). */
  readonly storePlacesRefreshed: number;
  /** Bozze di import di clienti chiuse, con il file cancellato (ADR-070). */
  readonly customerImportsClosed: number;
  /** Ordini online annullati perché nessuno li ha accettati in tempo. */
  readonly onlineOrdersExpired: number;
  /** Floral Care (ADR-082): cargos nati e contratti con mesi ancora da emettere. */
  /** Prezzi nuovi di Floral Care accettati dal cliente e applicati (M6-2a). */
  readonly carePriceChangesApplied: number;
  /** M6-3: contratti con le domande del mese date, e quelli senza per il saldo della fioreria. */
  readonly careAssistantMonthlyGiven: number;
  readonly careAssistantMonthlyShort: number;
  readonly careChargesIssued: number;
  readonly careChargesPending: number;
  /** Floral Care (ADR-075): visite nuove (con posto o da riprogrammare) e contratti chiusi. */
  readonly careVisitsCreated: number;
  readonly careContractsEnded: number;
  /** Floral Care (ADR-084): accessi alla pagina del cliente chiusi (contratto finito da 30 giorni). */
  readonly carePortalAccessClosed: number;
  /** Floral Care (ADR-078): foto cancellate e resoconti mandati dal lavoro. */
  readonly carePhotosDeleted: number;
  readonly careEmailsSent: number;
  /** Floral Care (ADR-084): riassunti dei messaggi dei clienti mandati alle fiorerie. */
  readonly careMessageDigestsSent: number;
  /** Fiorerie cancellate davvero, 30 giorni dopo "Eliminar florería" (ADR-074). */
  readonly tenantsPurged: number;
  /** M3: promemoria alle fiorerie per gli ordini online che scadono prima del prossimo giro. */
  readonly onlineOrdersReminded: number;
  /** M3: foto dei messaggi degli ordini cancellate (30 giorni dopo la chiusura). */
  readonly orderMessagePhotosDeleted: number;
  /** M3-3: foto delle prove di pagamento cancellate (stessa regola). */
  readonly paymentProofPhotosDeleted: number;
  /** M5: foto delle richieste di servizi cancellate (30 giorni dopo la chiusura). */
  readonly serviceRequestPhotosDeleted: number;
  /** M5-2: foto dei messaggi delle richieste cancellate (stessa regola). */
  readonly serviceRequestMessagePhotosDeleted: number;
  /** M8-2: email «¿Cómo te fue?» a chi ha ricevuto o ritirato un ordine online. */
  readonly orderReviewsAsked: number;
  /**
   * M7-1: abbonamenti di consegne («Flores cada semana»): ordini nati, consegne saltate per un
   * giorno chiuso, abbonamenti finiti per la loro durata.
   */
  readonly subscriptionOrdersCreated: number;
  readonly subscriptionDeliveriesClosed: number;
  readonly subscriptionsFinished: number;
  /** ADR-096: riassunti del giorno mandati alla squadra (uno per persona e fioreria). */
  readonly dailySummariesSent: number;
  /**
   * ADR-100: avvisi della piattaforma scritti (spesa IA oltre l'80% o il 100% del tetto, coda delle
   * immagini ferma). Con Sentry diventano problemi raggruppati per soglia e periodo.
   */
  readonly platformAlerts: number;
}

/** `mail`: per scrivere a chi compra quando il suo ordine scade (null nei test senza email). */
export async function runDailyMaintenance(
  mail: OrderMailDeps | null = null,
): Promise<MaintenanceResult> {
  // ADR-100: gli avvisi della piattaforma per primi (tre letture), così il limite di tempo della
  // rotta non li salta; un loro errore non ferma gli altri lavori.
  const platformAlerts = await checkPlatformHealthSafely();
  const rows = await getDb().$queryRaw<{ quotes_expired: number; invitations_expired: number }[]>`
    SELECT quotes_expired, invitations_expired FROM app_expire_overdue()`;
  const row = rows[0];
  // Prima si rinnovano le coordinate delle tiendas (a 25 giorni), poi si cancellano le scadute.
  const storePlacesRefreshed = await refreshStoreCoordinates();
  const purged = await getDb().$queryRaw<
    {
      addresses_purged: number;
      locations_purged: number;
      orders_purged: number;
      buyer_addresses_purged: number;
      requests_purged: number;
    }[]
  >`SELECT addresses_purged, locations_purged, orders_purged, buyer_addresses_purged,
      requests_purged
    FROM app_purge_place_coordinates()`;
  const purge = purged[0];
  const customerImportsClosed = await closeStaleCustomerImports();
  const onlineOrdersExpired = await expireUnacceptedOrders(mail);
  const onlineOrdersReminded = await remindPendingOrders(mail);
  // M7-1: gli ordini della settimana degli abbonamenti, prima degli altri lavori lunghi.
  const subscriptions = await runDeliverySubscriptions(mail);
  const orderReviewsAsked = await askForOrderReviews(mail);
  const orderMessagePhotosDeleted = await purgeOrderMessagePhotos();
  const paymentProofPhotosDeleted = await purgeOrderPaymentProofPhotos();
  const serviceRequestPhotosDeleted = await purgeServiceRequestPhotos();
  const serviceRequestMessagePhotosDeleted = await purgeServiceRequestMessagePhotos();
  // ADR-096: il riassunto del giorno, dopo gli ordini degli abbonamenti e prima di Floral Care.
  const dailySummaries = await sendDailySummaries(mail);
  const care = await runCareMaintenance(mail);
  const tenantsPurged = await purgeDeletedTenants();
  const result: MaintenanceResult = {
    quotesExpired: row?.quotes_expired ?? 0,
    invitationsExpired: row?.invitations_expired ?? 0,
    coordinatesPurged:
      (purge?.addresses_purged ?? 0) +
      (purge?.locations_purged ?? 0) +
      (purge?.orders_purged ?? 0) +
      (purge?.buyer_addresses_purged ?? 0) +
      (purge?.requests_purged ?? 0),
    storePlacesRefreshed,
    customerImportsClosed,
    onlineOrdersExpired,
    carePriceChangesApplied: care.priceChangesApplied,
    careAssistantMonthlyGiven: care.assistantMonthlyGiven,
    careAssistantMonthlyShort: care.assistantMonthlyShort,
    careChargesIssued: care.chargesIssued,
    careChargesPending: care.chargesPending,
    careVisitsCreated: care.visitsScheduled + care.visitsToReschedule,
    careContractsEnded: care.contractsEnded,
    carePortalAccessClosed: care.portalAccessClosed,
    carePhotosDeleted: care.photosDeleted,
    careEmailsSent: care.emailsSent,
    careMessageDigestsSent: care.messageDigestsSent,
    tenantsPurged,
    onlineOrdersReminded,
    orderMessagePhotosDeleted,
    paymentProofPhotosDeleted,
    serviceRequestPhotosDeleted,
    serviceRequestMessagePhotosDeleted,
    orderReviewsAsked,
    subscriptionOrdersCreated: subscriptions.ordersCreated,
    subscriptionDeliveriesClosed: subscriptions.deliveriesClosed,
    subscriptionsFinished: subscriptions.subscriptionsFinished,
    dailySummariesSent: dailySummaries.sent,
    platformAlerts,
  };
  logger.info(result, 'manutenzione giornaliera completata');
  return result;
}

async function checkPlatformHealthSafely(): Promise<number> {
  try {
    return await checkPlatformHealth();
  } catch (error) {
    logger.error({ err: error }, 'controllo degli avvisi della piattaforma non riuscito');
    return 0;
  }
}

/** Ogni quanto gira la manutenzione nel processo (fuori da Vercel). */
export const MAINTENANCE_INTERVAL_MS = 6 * 60 * 60 * 1000;
