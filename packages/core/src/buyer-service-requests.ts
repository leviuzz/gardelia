/**
 * Marketplace M5 (ADR-089) — le richieste dei servizi della vetrina viste e usate da chi le fa, dal
 * suo conto: il modulo, l'invio, «Mis solicitudes», la pagina della richiesta, «Cancelar solicitud»
 * e le foto di ispirazione.
 *
 * L'invio è come quello di un ordine online (`placeMarketplaceOrder`): la fioreria dallo slug
 * pubblicato, poi il contesto della fioreria con l'utente di chi compra e la RLS attiva. Tutto il
 * resto passa da `withBuyerRequest`: la fioreria la dà `app_buyer_request_shop` (solo per le
 * richieste della persona), poi il contesto della fioreria con la guardia `app.buyer_request_id`
 * (le tabelle della richiesta danno e accettano solo le righe di quella richiesta) e il controllo
 * che sia della persona e che la fioreria sia attiva. Una richiesta di un altro risponde 404 come
 * una inesistente.
 */
import {
  getDb,
  withBuyerRequestContext,
  withTenantContext,
  withUserContext,
  type TransactionClient,
} from '@floral/db';
import {
  AUDIT_ACTIONS,
  LEGAL_VERSION,
  SERVICE_REQUEST_LIMITS,
  SERVICE_REQUEST_OPEN_STATUSES,
  addDays,
  addMonths,
  canBuyerCancelServiceRequest,
  formatOrderNumber,
  formatServiceRequestNumber,
  isUuid,
  newId,
  resolveLocale,
  serviceRequestAddressSchema,
  serviceRequestAnswers,
  serviceRequestDateProblem,
  serviceRequestNeedsAddress,
  serviceRequestProblem,
  serviceRequestSchema,
  toFieldErrors,
  toIsoDate,
  todayInTimeZone,
  type CalendarDate,
  type CareFrequency,
  type CurrencyCode,
  type CustomerSubscriptionStatus,
  type ServiceRequestAddressInput,
  type ServiceRequestStatus,
  type StorefrontServiceKind,
  type SupportedLocale,
} from '@floral/domain';
import {
  bookingDestination,
  bookingPlaceTx,
  getCareBookingFormTx,
  readBuyerCareBookingTx,
  type BuyerCareBookingDto,
  type CareBookingFormDto,
} from './buyer-care-bookings';
import { linkBuyerCustomerTx } from './buyer-customer';
import { loadWeeklyRulesTx, windowDto, type WindowDto } from './delivery-calendar';
import {
  readBuyerDeliverySubscriptionTx,
  type BuyerDeliverySubscriptionDto,
} from './delivery-subscription-internals';
import type { RequestMeta } from './context';
import { ConflictError, NotFoundError, ValidationError } from './errors';
import { logger } from './logger';
import { normalizeUploadedPhoto } from './media/images';
import {
  deleteUnusedFiles,
  readStoredImage,
  storeFilesThenCommit,
  type FileToStore,
  type StoredImage,
} from './media/stored-files';
import { sendOrderMails, type OrderMailDeps } from './order-mail';
import { publishedTenantId, readPublishedServiceTx } from './public-store';
import { weeklyPlanProblemTx } from './quote-weekly-plan-internals';
import {
  isoDate,
  serviceRequestSelect,
  toServiceRequestDto,
  type ServiceRequestDetailDto,
} from './service-request-internals';
import { buyerServiceRequestMailTx, shopServiceRequestMailsTx } from './service-request-mail';
import {
  cancelOpenServiceQuoteTx,
  lockServiceRequestTx,
  readBuyerRequestThreadTx,
  readBuyerServiceQuoteTx,
  type BuyerRequestThreadDto,
  type BuyerServiceQuoteDto,
  type LockedServiceRequest,
} from './service-request-thread-internals';
import type { BuyerAddressDto, BuyerContext } from './services/buyer-account';
import {
  bookingAssistantData,
  bookingPriceData,
  evaluateCareBookingTx,
} from './services/care-booking-internals';
import { serviceNeedsReadiness, serviceReadinessTx } from './services/storefront-services';
import { nextTenantCounter, partsToDate } from './services/quote-internals';

function assertBuyer(buyer: Pick<BuyerContext, 'userId'>): void {
  if (!isUuid(buyer.userId)) throw new TypeError('BuyerContext senza un utente valido');
}

/** Le richieste aperte (nuove, con preventivo, accettate): il limite per persona e fioreria. */
const OPEN_STATUSES = SERVICE_REQUEST_OPEN_STATUSES;

// -----------------------------------------------------------------------------
// L'ingresso unico a una richiesta esistente
// -----------------------------------------------------------------------------

/** La fioreria della richiesta, come la vede chi l'ha fatta. */
export interface BuyerRequestShop {
  readonly tenantId: string;
  readonly slug: string;
  readonly name: string;
}

export interface BuyerRequestScope {
  readonly shop: BuyerRequestShop;
  /** La richiesta (bloccata con `lock`), nella stessa forma dei servizi della fioreria. */
  readonly request: LockedServiceRequest;
}

/**
 * Il solo ingresso di chi compra a una sua richiesta: trova la fioreria, apre il suo contesto con
 * la guardia sulla richiesta, la blocca se serve (`lock`) e ricontrolla proprietario e fioreria
 * attiva. NotFoundError in ogni altro caso.
 */
export async function withBuyerRequest<T>(
  buyer: Pick<BuyerContext, 'userId'>,
  requestId: string,
  fn: (tx: TransactionClient, scope: BuyerRequestScope) => Promise<T>,
  options: { readonly lock?: boolean } = {},
): Promise<T> {
  assertBuyer(buyer);
  if (!isUuid(requestId)) throw new NotFoundError('ServiceRequest');
  const rows = await withUserContext(
    getDb(),
    buyer.userId,
    (tx) =>
      tx.$queryRaw<
        { tenant_id: string; shop_slug: string; shop_name: string; shop_active: boolean }[]
      >`SELECT * FROM app_buyer_request_shop(${requestId}::uuid)`,
  );
  const found = rows[0];
  // Una fioreria in eliminazione (ADR-074) sparisce anche da qui.
  if (!found || !found.shop_active) throw new NotFoundError('ServiceRequest');
  const shop = { tenantId: found.tenant_id, slug: found.shop_slug, name: found.shop_name };
  return withBuyerRequestContext(
    getDb(),
    { tenantId: shop.tenantId, userId: buyer.userId, requestId },
    async (tx) => {
      const request = options.lock
        ? await lockServiceRequestTx(tx, shop.tenantId, requestId)
        : ((await tx.serviceRequest.findFirst({
            where: { tenantId: shop.tenantId, id: requestId },
            select: {
              id: true,
              number: true,
              status: true,
              statusChangedAt: true,
              buyerUserId: true,
              customerId: true,
            },
          })) as LockedServiceRequest | null);
      if (!request || request.buyerUserId !== buyer.userId) {
        throw new NotFoundError('ServiceRequest');
      }
      return fn(tx, { shop, request });
    },
  );
}

// -----------------------------------------------------------------------------
// Il modulo
// -----------------------------------------------------------------------------

export interface ServiceRequestFormDto {
  readonly store: {
    readonly slug: string;
    readonly name: string;
    readonly locale: SupportedLocale;
    readonly currency: string;
  };
  readonly service: {
    readonly id: string;
    readonly kind: StorefrontServiceKind;
    readonly name: string | null;
    readonly askDate: boolean;
    readonly askAddress: boolean;
  };
  /** Il modulo chiede un indirizzo (salvato o nuovo). */
  readonly needsAddress: boolean;
  /** Le date che si possono scegliere (`YYYY-MM-DD`, ora della fioreria): da domani a 12 mesi. */
  readonly minDate: string;
  readonly maxDate: string;
  /**
   * «Flores cada semana»: le fasce della fioreria con i giorni in cui valgono (M7-1: in «Horario»
   * solo quelle del giorno scelto), i giorni in cui non consegna e le chiusure dei prossimi 12 mesi
   * (la prima consegna non ci cade).
   */
  readonly windows: readonly WindowDto[];
  readonly closedWeekdays: readonly number[];
  readonly closures: readonly { readonly startDate: string; readonly endDate: string }[];
  /** Floral Care: le frequenze che la fioreria offre. */
  readonly careFrequencies: readonly CareFrequency[];
  /** M6-1: la prenotazione di Floral Care (fasce, primo giorno, termini, «desde»). */
  readonly care: CareBookingFormDto | null;
  readonly buyer: {
    readonly name: string;
    readonly phone: string | null;
    readonly addresses: readonly BuyerAddressDto[];
  };
  /** Richieste aperte di questa persona in questa fioreria; il modulo avvisa al limite. */
  readonly openCount: number;
}

/** Tutto ciò che serve al modulo della richiesta; null se il servizio non è in vetrina. */
export async function getServiceRequestForm(
  buyer: BuyerContext,
  slug: unknown,
  serviceId: unknown,
): Promise<ServiceRequestFormDto | null> {
  assertBuyer(buyer);
  if (!isUuid(serviceId)) return null;
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) return null;
  return withTenantContext(getDb(), { tenantId, userId: buyer.userId }, async (tx) => {
    const service = await readPublishedServiceTx(tx, tenantId, serviceId);
    if (!service) return null;
    const [tenant, windows, , user, profile, addresses, openCount] = await Promise.all([
      tx.tenant.findUniqueOrThrow({
        where: { id: tenantId },
        select: {
          slug: true,
          displayName: true,
          defaultLocale: true,
          currency: true,
          timezone: true,
          deliveryClosedWeekdays: true,
        },
      }),
      tx.deliveryWindow.findMany({
        where: { tenantId },
        orderBy: [{ startMinutes: 'asc' }, { endMinutes: 'asc' }],
        select: { startMinutes: true, endMinutes: true, weekdays: true },
      }),
      Promise.resolve(null),
      tx.user.findUniqueOrThrow({ where: { id: buyer.userId }, select: { name: true } }),
      tx.buyerProfile.findUnique({ where: { userId: buyer.userId }, select: { phone: true } }),
      tx.buyerAddress.findMany({
        where: { userId: buyer.userId, status: 'ACTIVE' },
        orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          label: true,
          recipientName: true,
          recipientPhone: true,
          addressLine1: true,
          addressLine2: true,
          neighborhood: true,
          city: true,
          region: true,
          postalCode: true,
          deliveryNotes: true,
          isDefault: true,
          placeId: true,
        },
      }),
      tx.serviceRequest.count({
        where: { tenantId, buyerUserId: buyer.userId, status: { in: [...OPEN_STATUSES] } },
      }),
    ]);
    const today = todayInTimeZone(tenant.timezone);
    const care = service.kind === 'CARE' ? await getCareBookingFormTx(tx, tenantId, tenant) : null;
    const maxDate = addMonths(today, SERVICE_REQUEST_LIMITS.monthsAhead);
    const closures =
      service.kind === 'WEEKLY'
        ? (await loadWeeklyRulesTx(tx, tenantId, today, addDays(maxDate, 7))).closures
        : [];
    return {
      store: {
        slug: tenant.slug,
        name: tenant.displayName,
        locale: resolveLocale(tenant.defaultLocale),
        currency: tenant.currency,
      },
      service: {
        id: service.id,
        kind: service.kind,
        name: service.name,
        askDate: service.askDate,
        askAddress: service.askAddress,
      },
      needsAddress: serviceRequestNeedsAddress(service),
      minDate: toIsoDate(addDays(today, 1)),
      maxDate: toIsoDate(maxDate),
      windows: windows.map(windowDto),
      closedWeekdays: tenant.deliveryClosedWeekdays,
      closures: closures.map((closure) => ({
        startDate: toIsoDate(closure.startDate),
        endDate: toIsoDate(closure.endDate),
      })),
      careFrequencies: care?.frequencies ?? [],
      care,
      buyer: { name: user.name, phone: profile?.phone ?? null, addresses },
      openCount,
    };
  });
}

// -----------------------------------------------------------------------------
// L'invio
// -----------------------------------------------------------------------------

export interface SubmitServiceRequestOptions {
  /** Chi compra è arrivato dalla ricerca di Gardelia (origine del cliente nel CRM, D-24). */
  readonly fromSearch: boolean;
  readonly request?: RequestMeta;
}

export interface SubmittedServiceRequestDto {
  readonly requestId: string;
  readonly numberLabel: string;
  /** Lo stesso invio era già arrivato (doppio clic, rete lenta): nessuna richiesta nuova. */
  readonly duplicate: boolean;
}

function formFields(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
}

/** Le foto di ispirazione, ricodificate senza EXIF, con le chiavi della richiesta. */
async function preparePhotos(tenantId: string, requestId: string, photos: readonly Uint8Array[]) {
  const files: FileToStore[] = [];
  const rows: {
    id: string;
    photoKey: string;
    photoThumbKey: string;
    photoWidth: number;
    photoHeight: number;
    sortOrder: number;
  }[] = [];
  for (const [index, bytes] of photos.entries()) {
    // L'errore va sul campo delle foto del modulo.
    const image = await normalizeUploadedPhoto(bytes, 'photos');
    const id = newId();
    const photoKey = `tenants/${tenantId}/service-requests/${requestId}-${id}.jpg`;
    const photoThumbKey = `tenants/${tenantId}/service-requests/${requestId}-${id}-thumb.jpg`;
    files.push(
      { key: photoKey, bytes: image.full.bytes, contentType: image.full.contentType },
      { key: photoThumbKey, bytes: image.thumb.bytes, contentType: image.thumb.contentType },
    );
    rows.push({
      id,
      photoKey,
      photoThumbKey,
      photoWidth: image.full.width,
      photoHeight: image.full.height,
      sortOrder: index,
    });
  }
  return { files, rows };
}

/** Il problema della prenotazione come errore del modulo (sul campo giusto) o della richiesta. */
function throwCareBookingProblem(problem: string | null): void {
  switch (problem) {
    case null:
      return;
    case 'care_frequency_not_offered':
      throw new ValidationError({ frequency: 'invalid_option' });
    case 'care_booking_no_plants':
    case 'amount_too_large':
      throw new ValidationError({ plantsSmall: problem });
    case 'required':
    case 'care_one_slot':
    case 'care_repeated_weekday':
    case 'too_many_items':
      throw new ValidationError({ slotIds: problem });
    case 'care_booking_start_too_soon':
    case 'care_booking_start_too_far':
      throw new ValidationError({ startDate: problem });
    // M6-2b: le date scelte a mano.
    case 'care_dates_required':
    case 'care_date_past':
    case 'care_date_too_soon':
    case 'care_date_too_far':
    case 'care_date_slot':
    case 'care_slot_weekday':
    case 'care_booking_date_unavailable':
      throw new ValidationError({ customDates: problem });
    case 'care_booking_terms_required':
      throw new ValidationError({ termsAccepted: problem });
    // M6-3: l'assistente scelto che la fioreria non offre più (o è spento).
    case 'care_booking_assistant_unavailable':
      throw new ValidationError({ assistant: problem });
    case 'care_out_of_range':
      throw new ConflictError('care_out_of_range');
    default:
      throw new ConflictError('care_booking_slot_unavailable');
  }
}

/**
 * «Enviar solicitud». La richiesta entra nella fioreria «Nuova», con il cliente del CRM collegato
 * (stessa email) o creato; chi compra e la fioreria ricevono un'email dopo il commit.
 */
export async function submitServiceRequest(
  buyer: BuyerContext,
  slug: unknown,
  serviceId: unknown,
  rawInput: unknown,
  photos: readonly Uint8Array[],
  options: SubmitServiceRequestOptions,
  deps: OrderMailDeps | null,
): Promise<SubmittedServiceRequestDto> {
  assertBuyer(buyer);
  const raw = formFields(rawInput);
  const files = photos.filter((photo) => photo.byteLength > 0);
  if (files.length > SERVICE_REQUEST_LIMITS.photos) {
    throw new ValidationError({ photos: 'too_many_photos' });
  }
  if (!isUuid(serviceId)) throw new NotFoundError('StorefrontService');
  const tenantId = await publishedTenantId(slug);
  if (!tenantId) throw new NotFoundError('OnlineStore');
  const scope = { tenantId, userId: buyer.userId };

  // Prima un controllo veloce (servizio, schema, doppio invio): una richiesta sbagliata non
  // elabora né carica le foto.
  const precheck = await withTenantContext(getDb(), scope, async (tx) => {
    const service = await readPublishedServiceTx(tx, tenantId, serviceId);
    if (!service) throw new ConflictError('service_unavailable');
    const tenant = await tx.tenant.findUniqueOrThrow({
      where: { id: tenantId },
      select: { currency: true },
    });
    const parsed = serviceRequestSchema(
      service,
      buyer.country,
      tenant.currency as CurrencyCode,
    ).safeParse(raw);
    if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
    const input = parsed.data;
    let newAddress: ServiceRequestAddressInput | null = null;
    const buyerAddressId = 'buyerAddressId' in input ? input.buyerAddressId : null;
    if (serviceRequestNeedsAddress(service) && !buyerAddressId) {
      const address = serviceRequestAddressSchema(buyer.country).safeParse(raw);
      if (!address.success) throw new ValidationError(toFieldErrors(address.error));
      newAddress = address.data;
    }
    const existing = await tx.serviceRequest.findFirst({
      where: { tenantId, buyerUserId: buyer.userId, submitKey: input.submitKey },
      select: { id: true, number: true },
    });
    return { service, input, newAddress, buyerAddressId, existing };
  });
  if (precheck.existing) {
    return {
      requestId: precheck.existing.id,
      numberLabel: formatServiceRequestNumber(precheck.existing.number),
      duplicate: true,
    };
  }
  const { service, input, newAddress, buyerAddressId } = precheck;

  const requestId = newId();
  const prepared = await preparePhotos(tenantId, requestId, files);
  const commit = () =>
    withTenantContext(getDb(), scope, async (tx) => {
      // Una richiesta alla volta per persona e fioreria: il limite delle aperte regge anche a due
      // invii insieme.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`service-request:${tenantId}:${buyer.userId}`}))`;
      const existing = await tx.serviceRequest.findFirst({
        where: { tenantId, buyerUserId: buyer.userId, submitKey: input.submitKey },
        select: { id: true, number: true },
      });
      if (existing) {
        return { id: existing.id, number: existing.number, duplicate: true, mails: [] };
      }
      // Il servizio si rilegge sotto il lock: spento o archiviato nel frattempo = non disponibile.
      const current = await readPublishedServiceTx(tx, tenantId, service.id);
      const [tenant, user, openRequests] = await Promise.all([
        tx.tenant.findUniqueOrThrow({
          where: { id: tenantId },
          select: { timezone: true, currency: true, deliveryClosedWeekdays: true },
        }),
        tx.user.findUniqueOrThrow({
          where: { id: buyer.userId },
          select: { name: true, email: true },
        }),
        tx.serviceRequest.count({
          where: { tenantId, buyerUserId: buyer.userId, status: { in: [...OPEN_STATUSES] } },
        }),
      ]);
      const problem = serviceRequestProblem({
        available: current !== null,
        kind: service.kind,
        ...(serviceNeedsReadiness(service.kind)
          ? await serviceReadinessTx(tx, tenantId)
          : { careReady: true, weeklyIncluded: true }),
        openRequests,
      });
      if (problem) throw new ConflictError(problem);

      const date = 'date' in input ? input.date : null;
      const dateProblem = serviceRequestDateProblem(date, todayInTimeZone(tenant.timezone));
      if (dateProblem) throw new ValidationError({ date: dateProblem });

      if (input.kind === 'WEEKLY') {
        // M7-1: le regole del piano della settimana (le stesse del preventivo): un giorno in cui la
        // fioreria consegna, una sua fascia di quel giorno (vuota = qualsiasi ora), la prima
        // consegna non in una chiusura. «A partir de» è già da domani a 12 mesi.
        const problem = await weeklyPlanProblemTx(
          tx,
          tenantId,
          { weekday: input.weekday, window: input.window, startDate: input.date },
          todayInTimeZone(tenant.timezone),
        );
        if (problem) {
          throw new ValidationError({
            [problem.field === 'startDate' ? 'date' : problem.field]: problem.code,
          });
        }
      }

      // L'indirizzo COPIATO nella richiesta: da «Mi cuenta» o nuovo.
      let address: {
        addressLine1: string;
        addressLine2: string | null;
        neighborhood: string | null;
        city: string;
        region: string;
        postalCode: string;
        deliveryNotes: string | null;
      } | null = null;
      if (serviceRequestNeedsAddress(service)) {
        if (buyerAddressId) {
          const saved = await tx.buyerAddress.findFirst({
            where: { id: buyerAddressId, userId: buyer.userId, status: 'ACTIVE' },
          });
          if (!saved) throw new ValidationError({ buyerAddressId: 'invalid_option' });
          address = saved;
        } else {
          address = newAddress;
        }
      }

      // M7-1: «Flores cada semana» tiene la posizione dell'indirizzo (Google, come la prenotazione):
      // la fioreria propone il costo di ogni consegna dalla distanza. Si cancella dopo 30 giorni.
      const weeklyPlace =
        input.kind === 'WEEKLY' ? await bookingPlaceTx(tx, buyer, raw, buyerAddressId) : null;

      // M6-1: la prenotazione di Floral Care, con il prezzo e le fasce calcolati qui (mai dal
      // browser). Le fasce non si tengono: «Disponible» si ricontrolla quando la fioreria accetta.
      let booking: {
        readonly place: Awaited<ReturnType<typeof bookingPlaceTx>>;
        readonly evaluation: NonNullable<Awaited<ReturnType<typeof evaluateCareBookingTx>>>;
        readonly startDate: CalendarDate;
      } | null = null;
      if (input.kind === 'CARE') {
        const place = await bookingPlaceTx(tx, buyer, raw, buyerAddressId);
        const evaluation = await evaluateCareBookingTx(tx, tenantId, {
          timezone: tenant.timezone,
          choice: {
            plants: input,
            frequency: input.frequency,
            slotIds: input.slotIds,
            customDates: input.frequency === 'CUSTOM' ? input.customDates : [],
            startDate: input.startDate ?? null,
            termsAccepted: input.termsAccepted,
            assistant: input.assistant,
          },
          destination: bookingDestination(place),
        });
        if (!evaluation) throw new ConflictError('service_care_not_ready');
        throwCareBookingProblem(evaluation.problem);
        // Con le date scelte a mano il primo giorno è la prima data (le date arrivano in ordine).
        const startDate =
          input.frequency === 'CUSTOM' ? input.customDates[0]?.date : input.startDate;
        if (!startDate) throw new ValidationError({ startDate: 'required' });
        booking = { place, evaluation, startDate };
      }

      // Cliente del CRM della fioreria: quello con la stessa email, o uno nuovo (il telefono si
      // scrive su chi non ne aveva uno, come per gli ordini online). Con «Quiero recibir
      // promociones» il consenso si accende (M8-1): dalla prenotazione di Floral Care o da una
      // richiesta.
      const crm = await linkBuyerCustomerTx(tx, {
        tenantId,
        user: { id: buyer.userId, ...user },
        contactPhone: input.contactPhone,
        fromSearch: options.fromSearch,
        marketingConsent: input.marketingConsent
          ? { via: booking ? 'care_booking' : 'service_request' }
          : null,
        request: options.request,
      });
      const number = await nextTenantCounter(tx, tenantId, 'service_request');
      await tx.serviceRequest.create({
        data: {
          id: requestId,
          tenantId,
          number,
          serviceId: service.id,
          kind: service.kind,
          status: 'NEW',
          buyerUserId: buyer.userId,
          customerId: crm.customerId,
          preferredDate: date ? partsToDate(date) : booking ? partsToDate(booking.startDate) : null,
          addressLine1: address?.addressLine1 ?? null,
          addressLine2: address?.addressLine2 ?? null,
          neighborhood: address?.neighborhood ?? null,
          city: address?.city ?? null,
          region: address?.region ?? null,
          postalCode: address?.postalCode ?? null,
          addressNotes: address?.deliveryNotes ?? null,
          currency: tenant.currency,
          budgetMinor: 'budget' in input ? input.budget : null,
          contactPhone: input.contactPhone,
          message: input.message,
          answers: serviceRequestAnswers(input),
          ...(booking ? booking.place : {}),
          ...(weeklyPlace ?? {}),
          submitKey: input.submitKey,
        },
      });
      if (booking && input.kind === 'CARE') {
        const quote = booking.evaluation.quote!;
        const terms = (booking.evaluation.settings.termsText ?? '').trim();
        await tx.careBookingRequest.create({
          data: {
            tenantId,
            requestId,
            plantsSmall: input.plantsSmall,
            plantsMedium: input.plantsMedium,
            plantsLarge: input.plantsLarge,
            frequency: input.frequency,
            // M6-2b: con le date scelte a mano la fascia di ogni data, nella stessa posizione.
            ...(input.frequency === 'CUSTOM'
              ? {
                  slotIds: input.customDates.map((item) => item.slotId),
                  customDates: input.customDates.map((item) => partsToDate(item.date)),
                }
              : { slotIds: [...new Set(input.slotIds)], customDates: [] }),
            startDate: partsToDate(booking.startDate),
            currency: tenant.currency,
            ...bookingPriceData(quote),
            // M6-3: l'assistente scelto con l'offerta vista (domande al mese e canone).
            ...bookingAssistantData(input.assistant, booking.evaluation.assistantOffer),
            termsText: terms === '' ? null : terms,
            termsAcceptedAt: terms === '' ? null : new Date(),
          },
        });
      }
      if (prepared.rows.length > 0) {
        await tx.serviceRequestPhoto.createMany({
          data: prepared.rows.map((row) => ({ ...row, tenantId, requestId })),
        });
      }
      await tx.auditLog.create({
        data: {
          tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.serviceRequestSubmitted,
          entityType: 'ServiceRequest',
          entityId: requestId,
          metadata: {
            number: formatServiceRequestNumber(number),
            kind: service.kind,
            photos: prepared.rows.length,
            source: crm.acquisitionSource,
            newCustomer: crm.created,
            customerPhoneAdded: crm.phoneAdded,
            // Versione dei termini e dell'aviso accettati inviando la richiesta (ADR-068).
            termsVersion: LEGAL_VERSION,
          },
          requestId: options.request?.requestId ?? null,
          ipAddress: options.request?.ipAddress ?? null,
        },
      });
      // Il telefono di chi compra resta nel suo profilo per la prossima volta.
      await tx.$executeRaw`INSERT INTO "BuyerProfile" ("userId", "phone", "updatedAt")
      VALUES (${buyer.userId}::uuid, ${input.contactPhone}, CURRENT_TIMESTAMP)
      ON CONFLICT ("userId") DO UPDATE SET "phone" = EXCLUDED."phone", "updatedAt" = CURRENT_TIMESTAMP`;
      const mails = deps
        ? [
            await buyerServiceRequestMailTx(tx, tenantId, requestId, 'received', deps),
            ...(await shopServiceRequestMailsTx(tx, tenantId, requestId, 'new', deps)),
          ].filter((mail) => mail !== null)
        : [];
      return { id: requestId, number, duplicate: false, mails };
    });

  const saved =
    prepared.files.length > 0 ? await storeFilesThenCommit(prepared.files, commit) : await commit();
  if (!saved) throw new NotFoundError('ServiceRequest');
  if (saved.duplicate && prepared.files.length > 0) {
    await deleteUnusedFiles(prepared.files.map((file) => file.key));
  }
  if (!saved.duplicate) logger.info({ tenantId, requestId }, 'richiesta di un servizio ricevuta');
  if (deps && saved.mails.length > 0) await sendOrderMails(deps.mailer, saved.mails);
  return {
    requestId: saved.id,
    numberLabel: formatServiceRequestNumber(saved.number),
    duplicate: saved.duplicate,
  };
}

// -----------------------------------------------------------------------------
// «Mis solicitudes» e la pagina della richiesta
// -----------------------------------------------------------------------------

export interface BuyerServiceRequestDto {
  readonly id: string;
  readonly shop: { readonly slug: string; readonly name: string; readonly active: boolean };
  readonly numberLabel: string;
  readonly kind: StorefrontServiceKind;
  /** Solo i servizi della fioreria; i predefiniti hanno il nome dalla lingua. */
  readonly serviceName: string | null;
  readonly status: ServiceRequestStatus;
  readonly preferredDate: string | null;
  readonly createdAt: Date;
  /** M5-2: messaggi della fioreria ancora da leggere. */
  readonly newMessages: number;
  /** M7-1: lo stato dell'abbonamento nato dalla richiesta («Suscripción activa»), o null. */
  readonly subscriptionStatus: CustomerSubscriptionStatus | null;
}

/** Le richieste della persona in tutte le fiorerie (le 100 più recenti). */
export async function listBuyerServiceRequests(
  buyer: BuyerContext,
): Promise<BuyerServiceRequestDto[]> {
  assertBuyer(buyer);
  const rows = await withUserContext(
    getDb(),
    buyer.userId,
    (tx) =>
      tx.$queryRaw<
        {
          request_id: string;
          shop_slug: string;
          shop_name: string;
          shop_active: boolean;
          number: number;
          kind: string;
          service_name: string | null;
          status: string;
          preferred_date: Date | null;
          created_at: Date;
          new_messages: number;
          subscription_status: string | null;
        }[]
      >`SELECT * FROM app_buyer_service_requests()`,
  );
  return rows.map((row) => ({
    id: row.request_id,
    shop: { slug: row.shop_slug, name: row.shop_name, active: row.shop_active },
    numberLabel: formatServiceRequestNumber(row.number),
    kind: row.kind as StorefrontServiceKind,
    serviceName: row.service_name,
    status: row.status as ServiceRequestStatus,
    preferredDate: isoDate(row.preferred_date),
    createdAt: row.created_at,
    newMessages: row.new_messages,
    subscriptionStatus: row.subscription_status as CustomerSubscriptionStatus | null,
  }));
}

export interface BuyerServiceRequestDetailDto {
  readonly shop: BuyerRequestShop;
  readonly request: ServiceRequestDetailDto;
  readonly canCancel: boolean;
  /** M5-2: il preventivo inviato (o accettato, o scaduto) della richiesta, con le righe. */
  readonly quote: BuyerServiceQuoteDto | null;
  /** M5-2: il proprio «No, gracias» all'ultimo preventivo (la fioreria può mandarne un altro). */
  readonly quoteDeclined: { readonly at: Date; readonly reason: string | null } | null;
  /** M5-2: l'ordine nato dalla richiesta, nel proprio conto («Ver mi pedido»). */
  readonly order: { readonly id: string; readonly numberLabel: string } | null;
  /** M5-2: i messaggi con la fioreria. */
  readonly thread: BuyerRequestThreadDto;
  /** Il fuso della fioreria, per le ore dei messaggi. */
  readonly timeZone: string;
  /** M6-1: la prenotazione di Floral Care (piante, fasce, prezzo visto, proposta). */
  readonly booking: BuyerCareBookingDto | null;
  /** M7-1: l'abbonamento nato dalla richiesta «Flores cada semana» («Tu suscripción»). */
  readonly subscription: BuyerDeliverySubscriptionDto | null;
}

/** La pagina della richiesta nel conto di chi l'ha fatta. */
export async function getBuyerServiceRequest(
  buyer: BuyerContext,
  requestId: string,
  options: { readonly messagePages?: number } = {},
): Promise<BuyerServiceRequestDetailDto> {
  return withBuyerRequest(buyer, requestId, async (tx, { shop, request }) => {
    const [row, tenant] = await Promise.all([
      tx.serviceRequest.findFirstOrThrow({
        where: { tenantId: shop.tenantId, id: request.id },
        select: { ...serviceRequestSelect, quoteDeclinedAt: true, quoteDeclineReason: true },
      }),
      tx.tenant.findUniqueOrThrow({ where: { id: shop.tenantId }, select: { timezone: true } }),
    ]);
    const dto = toServiceRequestDto(row);
    const [quote, order, thread, booking, subscription] = await Promise.all([
      readBuyerServiceQuoteTx(tx, shop.tenantId, request, tenant.timezone),
      tx.order.findFirst({
        where: {
          tenantId: shop.tenantId,
          placedOnline: true,
          buyerUserId: buyer.userId,
          quote: { serviceRequestId: request.id },
        },
        select: { id: true, number: true },
      }),
      readBuyerRequestThreadTx(tx, shop.tenantId, request, buyer.userId, options.messagePages ?? 1),
      dtoIsCare(row.kind) ? readBuyerCareBookingTx(tx, shop.tenantId, request) : null,
      row.kind === 'WEEKLY'
        ? readBuyerDeliverySubscriptionTx(
            tx,
            shop.tenantId,
            request.id,
            buyer.userId,
            todayInTimeZone(tenant.timezone),
          )
        : null,
    ]);
    return {
      shop,
      request: dto,
      canCancel: canBuyerCancelServiceRequest(dto.status),
      quote,
      quoteDeclined:
        dto.status === 'NEW' && row.quoteDeclinedAt
          ? { at: row.quoteDeclinedAt, reason: row.quoteDeclineReason }
          : null,
      order: order ? { id: order.id, numberLabel: formatOrderNumber(order.number) } : null,
      thread,
      timeZone: tenant.timezone,
      booking,
      subscription,
    };
  });
}

function dtoIsCare(kind: string): boolean {
  return kind === 'CARE';
}

/** «Cancelar solicitud» finché è aperta; la fioreria riceve un'email dopo il commit. */
export async function cancelBuyerServiceRequest(
  buyer: BuyerContext,
  requestId: string,
  deps: OrderMailDeps | null,
): Promise<void> {
  const result = await withBuyerRequest(
    buyer,
    requestId,
    async (tx, { shop, request }) => {
      if (!canBuyerCancelServiceRequest(request.status)) {
        throw new ConflictError('service_request_closed');
      }
      // M5-2: il preventivo ancora in bozza o inviato non vale più.
      const cancelledQuote = await cancelOpenServiceQuoteTx(tx, shop.tenantId, request.id);
      await tx.serviceRequest.update({
        where: { id: request.id, tenantId: shop.tenantId },
        data: { status: 'CANCELLED', statusChangedAt: new Date() },
      });
      await tx.auditLog.create({
        data: {
          tenantId: shop.tenantId,
          actorUserId: buyer.userId,
          action: AUDIT_ACTIONS.serviceRequestCancelledByBuyer,
          entityType: 'ServiceRequest',
          entityId: request.id,
          metadata: {
            number: formatServiceRequestNumber(request.number),
            ...(cancelledQuote !== null ? { quoteCancelled: true } : {}),
          },
        },
      });
      const mails = deps
        ? await shopServiceRequestMailsTx(tx, shop.tenantId, request.id, 'cancelled', deps)
        : [];
      return { tenantId: shop.tenantId, mails };
    },
    { lock: true },
  );
  logger.info({ tenantId: result.tenantId, requestId }, "richiesta annullata da chi l'ha fatta");
  if (deps && result.mails.length > 0) await sendOrderMails(deps.mailer, result.mails);
}

/** Una foto di ispirazione della propria richiesta (finché i file ci sono). */
export async function getBuyerServiceRequestPhoto(
  buyer: BuyerContext,
  requestId: string,
  photoId: string,
  size: 'full' | 'thumb',
): Promise<StoredImage> {
  if (!isUuid(photoId)) throw new NotFoundError('ServiceRequestPhoto');
  const photo = await withBuyerRequest(buyer, requestId, (tx, { shop, request }) =>
    tx.serviceRequestPhoto.findFirst({
      where: { tenantId: shop.tenantId, requestId: request.id, id: photoId, photoDeletedAt: null },
      select: { photoKey: true, photoThumbKey: true },
    }),
  );
  if (!photo) throw new NotFoundError('ServiceRequestPhoto');
  return readStoredImage(
    size === 'thumb' ? photo.photoThumbKey : photo.photoKey,
    'image/jpeg',
    'ServiceRequestPhoto',
  );
}
