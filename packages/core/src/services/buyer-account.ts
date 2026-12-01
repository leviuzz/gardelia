/**
 * Conto del cliente del marketplace (blocco C1, ADR-064): i dati di chi compra
 * appartengono alla persona, non a una fioreria. Ogni funzione lavora dentro `withUserContext`,
 * con la RLS per utente (`"userId" = app_current_user_id()`), e filtra comunque per `userId`
 * (difesa in profondità, come per i tenant).
 *
 * Il `BuyerContext` si costruisce solo dalla sessione (web: `getBuyerContext()`), mai da un ID
 * arrivato dal browser.
 */
import { getDb, withUserContext, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  BUYER_LIMITS,
  buyerAccountDeletionBlockers,
  buyerAddressSchema,
  buyerProfileSchema,
  formatOrderNumber,
  formatServiceRequestNumber,
  formatTimeOfDay,
  formatSubscriptionNumber,
  freshCoordinates,
  isUuid,
  nextStoredPlace,
  toFieldErrors,
  type BuyerAccountDeletionBlocker,
  type Coordinates,
  type MarketCountry,
} from '@floral/domain';
import { recordPlatformSecurityEvent } from '../audit';
import { NotFoundError, ValidationError } from '../errors';

export interface BuyerContext {
  readonly userId: string;
  /** Mercato degli indirizzi (V1: solo Messico). */
  readonly country: MarketCountry;
}

export interface BuyerAddressDto {
  readonly id: string;
  readonly label: string | null;
  readonly recipientName: string | null;
  readonly recipientPhone: string | null;
  readonly addressLine1: string;
  readonly addressLine2: string | null;
  readonly neighborhood: string | null;
  readonly city: string;
  readonly region: string;
  readonly postalCode: string;
  readonly deliveryNotes: string | null;
  readonly isDefault: boolean;
  /** Google Places (ADR-059): presente se l'indirizzo è stato scelto fra i suggerimenti. */
  readonly placeId: string | null;
}

export interface BuyerAccountDto {
  readonly name: string;
  readonly email: string;
  readonly phone: string | null;
  /** Attivi, il predefinito per primo. */
  readonly addresses: readonly BuyerAddressDto[];
}

const ADDRESS_SELECT = {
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
} as const;

/**
 * Apre (la prima volta) e legge il conto cliente. Da quando esiste, l'accesso senza fiorerie porta
 * a "Mi cuenta" invece che alla creazione di una fioreria. Idempotente.
 */
export async function openBuyerAccount(ctx: BuyerContext): Promise<BuyerAccountDto> {
  assertBuyer(ctx);
  return withUserContext(getDb(), ctx.userId, async (tx) => {
    const user = await tx.user.findUniqueOrThrow({
      where: { id: ctx.userId },
      select: { name: true, email: true },
    });
    await ensureProfile(tx, ctx);
    const profile = await tx.buyerProfile.findUniqueOrThrow({
      where: { userId: ctx.userId },
      select: { phone: true },
    });
    const addresses = await tx.buyerAddress.findMany({
      where: { userId: ctx.userId, status: 'ACTIVE' },
      select: ADDRESS_SELECT,
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
    });
    return { name: user.name, email: user.email, phone: profile.phone, addresses };
  });
}

/** L'utente ha già aperto il conto cliente (per decidere dove portarlo dopo l'accesso). */
export async function hasBuyerAccount(ctx: Pick<BuyerContext, 'userId'>): Promise<boolean> {
  if (!isUuid(ctx.userId)) return false;
  const profile = await withUserContext(getDb(), ctx.userId, (tx) =>
    tx.buyerProfile.findUnique({ where: { userId: ctx.userId }, select: { userId: true } }),
  );
  return profile !== null;
}

/** Telefono di contatto per le fiorerie che consegnano. */
export async function updateBuyerProfile(ctx: BuyerContext, rawInput: unknown): Promise<void> {
  assertBuyer(ctx);
  const parsed = buyerProfileSchema(ctx.country).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  await withUserContext(getDb(), ctx.userId, async (tx) => {
    await ensureProfile(tx, ctx);
    await tx.buyerProfile.update({
      where: { userId: ctx.userId },
      data: { phone: parsed.data.phone },
    });
  });
}

function parseAddress(ctx: BuyerContext, rawInput: unknown) {
  const parsed = buyerAddressSchema(ctx.country).safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  return parsed.data;
}

/** Campi nascosti di Google Places del form (li compila la ricerca dell'indirizzo). */
function placeFields(rawInput: unknown): Record<string, unknown> {
  return rawInput && typeof rawInput === 'object' ? (rawInput as Record<string, unknown>) : {};
}

/**
 * Crea il profilo se manca. `ON CONFLICT DO NOTHING` e non l'upsert di Prisma, che con due richieste
 * contemporanee (doppio clic, due schede) proverebbe a crearlo due volte.
 */
async function ensureProfile(tx: TransactionClient, ctx: BuyerContext): Promise<void> {
  await tx.$executeRaw`INSERT INTO "BuyerProfile" ("userId", "updatedAt")
    VALUES (${ctx.userId}::uuid, CURRENT_TIMESTAMP) ON CONFLICT ("userId") DO NOTHING`;
}

/**
 * Blocca il profilo della persona (e lo crea se manca): le modifiche agli indirizzi della stessa
 * persona passano una alla volta, così non nascono due predefiniti.
 */
async function lockProfile(tx: TransactionClient, ctx: BuyerContext): Promise<void> {
  await ensureProfile(tx, ctx);
  await tx.$queryRaw`SELECT "userId" FROM "BuyerProfile" WHERE "userId" = ${ctx.userId}::uuid FOR UPDATE`;
}

/** Lo stesso blocco del profilo per gli altri dati della persona (le date di M8-1). */
export async function lockBuyerProfileTx(tx: TransactionClient, userId: string): Promise<void> {
  await lockProfile(tx, { userId, country: 'MX' });
}

export async function addBuyerAddress(
  ctx: BuyerContext,
  rawInput: unknown,
): Promise<{ id: string }> {
  assertBuyer(ctx);
  const input = parseAddress(ctx, rawInput);
  return withUserContext(getDb(), ctx.userId, async (tx) => {
    await lockProfile(tx, ctx);
    const activeCount = await tx.buyerAddress.count({
      where: { userId: ctx.userId, status: 'ACTIVE' },
    });
    if (activeCount >= BUYER_LIMITS.addresses) {
      throw new ValidationError({ _form: 'too_many_items' });
    }
    // Il primo indirizzo diventa predefinito; un nuovo predefinito sostituisce il precedente.
    const isDefault = input.isDefault || activeCount === 0;
    if (isDefault) {
      await tx.buyerAddress.updateMany({
        where: { userId: ctx.userId, isDefault: true },
        data: { isDefault: false },
      });
    }
    const address = await tx.buyerAddress.create({
      data: {
        userId: ctx.userId,
        ...input,
        ...nextStoredPlace(placeFields(rawInput), null, new Date()),
        isDefault,
        countryCode: ctx.country,
      },
      select: { id: true },
    });
    return { id: address.id };
  });
}

export async function updateBuyerAddress(
  ctx: BuyerContext,
  addressId: string,
  rawInput: unknown,
): Promise<void> {
  assertBuyer(ctx);
  if (!isUuid(addressId)) throw new NotFoundError('BuyerAddress');
  const input = parseAddress(ctx, rawInput);
  const found = await withUserContext(getDb(), ctx.userId, async (tx) => {
    await lockProfile(tx, ctx);
    const address = await tx.buyerAddress.findFirst({
      where: { id: addressId, userId: ctx.userId, status: 'ACTIVE' },
    });
    if (!address) return false;
    if (input.isDefault && !address.isDefault) {
      await tx.buyerAddress.updateMany({
        where: { userId: ctx.userId, isDefault: true },
        data: { isDefault: false },
      });
    }
    await tx.buyerAddress.update({
      where: { id: address.id },
      // Non si toglie il flag all'unico predefinito senza sceglierne un altro.
      data: {
        ...input,
        ...nextStoredPlace(placeFields(rawInput), address, new Date()),
        isDefault: input.isDefault || address.isDefault,
      },
    });
    return true;
  });
  // Un indirizzo di un'altra persona è invisibile (RLS): risponde come uno inesistente.
  if (!found) throw new NotFoundError('BuyerAddress');
}

export async function archiveBuyerAddress(ctx: BuyerContext, addressId: string): Promise<void> {
  assertBuyer(ctx);
  if (!isUuid(addressId)) throw new NotFoundError('BuyerAddress');
  const found = await withUserContext(getDb(), ctx.userId, async (tx) => {
    await lockProfile(tx, ctx);
    const address = await tx.buyerAddress.findFirst({
      where: { id: addressId, userId: ctx.userId, status: 'ACTIVE' },
    });
    if (!address) return false;
    await tx.buyerAddress.update({
      where: { id: address.id },
      data: { status: 'ARCHIVED', isDefault: false },
    });
    if (address.isDefault) {
      // Promuove a predefinito l'indirizzo attivo più vecchio, se esiste.
      const next = await tx.buyerAddress.findFirst({
        where: { userId: ctx.userId, status: 'ACTIVE' },
        orderBy: { createdAt: 'asc' },
        select: { id: true },
      });
      if (next) {
        await tx.buyerAddress.update({ where: { id: next.id }, data: { isDefault: true } });
      }
    }
    return true;
  });
  if (!found) throw new NotFoundError('BuyerAddress');
}

function assertBuyer(ctx: BuyerContext): void {
  if (!isUuid(ctx.userId)) throw new TypeError('BuyerContext senza un utente valido');
}

export interface BuyerSearchAddressDto {
  readonly id: string;
  /** Etichetta o via, per dire dove si cerca. */
  readonly label: string;
  readonly city: string;
  /** Coordinate ancora valide (ADR-059), o null: allora si cerca per città. */
  readonly coordinates: Coordinates | null;
}

/**
 * Indirizzi salvati per cercare le fiorerie (ADR-066), senza aprire il conto cliente: chi non l'ha
 * mai aperto non ne ha.
 */
export async function listBuyerSearchAddresses(
  ctx: BuyerContext,
): Promise<readonly BuyerSearchAddressDto[]> {
  assertBuyer(ctx);
  const rows = await withUserContext(getDb(), ctx.userId, (tx) =>
    tx.buyerAddress.findMany({
      where: { userId: ctx.userId, status: 'ACTIVE' },
      orderBy: [{ isDefault: 'desc' }, { createdAt: 'asc' }],
      select: {
        id: true,
        label: true,
        addressLine1: true,
        city: true,
        latitude: true,
        longitude: true,
        coordinatesAt: true,
      },
    }),
  );
  const now = new Date();
  return rows.map((row) => ({
    id: row.id,
    label: row.label ?? row.addressLine1,
    city: row.city,
    coordinates: freshCoordinates(row, now),
  }));
}

// -----------------------------------------------------------------------------
// Diritti di chi compra (ADR-068): i suoi dati e la cancellazione del conto
// -----------------------------------------------------------------------------

interface BuyerOrderStatusRow {
  readonly shop_name: string;
  /** La fioreria è attiva (non sospesa dalla piattaforma né in eliminazione). */
  readonly shop_active: boolean;
  readonly number: number;
  readonly status: string;
  readonly fulfillment_mode: string;
  readonly scheduled_date: Date | null;
  readonly total_minor: number;
  readonly currency: string;
  readonly created_at: Date;
}

async function buyerOrderRows(tx: TransactionClient): Promise<BuyerOrderStatusRow[]> {
  // L'utente viene solo dal contesto (`app_buyer_orders`, ADR-067).
  return tx.$queryRaw<BuyerOrderStatusRow[]>`
    SELECT shop_name, shop_active, number, status, fulfillment_mode, scheduled_date, total_minor,
           currency, created_at
    FROM app_buyer_orders()`;
}

/** I dati della persona, in un documento da scaricare ("Descargar mis datos", diritto di accesso). */
export interface BuyerDataExport {
  readonly exportedAt: string;
  readonly account: {
    readonly name: string;
    readonly email: string;
    readonly language: string;
    readonly createdAt: string;
    readonly phone: string | null;
  };
  readonly addresses: readonly (Omit<BuyerAddressDto, 'id' | 'placeId'> & {
    readonly status: string;
    readonly createdAt: string;
  })[];
  readonly orders: readonly {
    readonly shop: string;
    readonly number: string;
    readonly status: string;
    readonly mode: string;
    readonly scheduledDate: string | null;
    readonly totalMinor: number;
    readonly currency: string;
    readonly createdAt: string;
  }[];
  /** I messaggi scritti dalla persona alle fiorerie sui suoi ordini online (M3, ADR-088). */
  readonly orderMessages: readonly {
    readonly shop: string;
    readonly order: string;
    readonly sentAt: string;
    readonly text: string;
    readonly withPhoto: boolean;
    /** M3-2: la risposta «Sí» / «No» a una domanda della fioreria (`YES` | `NO`). */
    readonly answer?: string | null;
  }[];
  /** M3-2: le risposte ai cambi proposti dalle fiorerie (l'ultima per ordine). */
  readonly orderChangeAnswers: readonly {
    readonly shop: string;
    readonly order: string;
    readonly answeredAt: string;
    /** `CONFIRMED` («Confirmar») o `DECLINED` («No, gracias»). */
    readonly answer: string;
    readonly reason: string | null;
  }[];
  /** M3-3: le prove di pagamento caricate dalla persona, con la risposta della fioreria. */
  readonly orderPaymentProofs: readonly {
    readonly shop: string;
    readonly order: string;
    readonly sentAt: string;
    readonly amountMinor: number;
    readonly currency: string;
    readonly note: string | null;
    /** `PENDING`, `CONFIRMED` o `REJECTED`. */
    readonly status: string;
    readonly rejectReason: string | null;
  }[];
  /** M8-2: le opinioni scritte dalla persona sugli ordini online, con la risposta della fioreria. */
  readonly orderReviews: readonly {
    readonly shop: string;
    readonly order: string;
    readonly writtenAt: string;
    readonly rating: number;
    readonly comment: string | null;
    readonly reply: string | null;
    /** `VISIBLE` o `HIDDEN` (nascosta da Gardelia). */
    readonly status: string;
  }[];
  /** M5: le richieste di servizi della vetrina (senza ID interni né foto). */
  readonly serviceRequests: readonly {
    readonly shop: string;
    readonly number: string;
    /** `EVENT`, `VENUE`, `WEEKLY`, `CARE` o `CUSTOM`. */
    readonly kind: string;
    /** Il nome del servizio della fioreria; null per i predefiniti. */
    readonly service: string | null;
    readonly status: string;
    readonly sentAt: string;
    readonly preferredDate: string | null;
    readonly city: string | null;
    readonly budgetMinor: number | null;
    readonly currency: string;
    readonly contactPhone: string;
    readonly message: string | null;
    readonly declineReason: string | null;
    /** M5-2: il proprio motivo del «No, gracias» all'ultimo preventivo. */
    readonly quoteDeclineReason: string | null;
  }[];
  /**
   * M7-1: gli abbonamenti «Flores cada semana» nati dalle proprie richieste (senza indirizzi né le
   * note della fioreria), con le consegne saltate da sé.
   */
  readonly deliverySubscriptions: readonly {
    readonly shop: string;
    readonly number: string;
    readonly request: string;
    /** `ACTIVE`, `PAUSED` o `ENDED`. */
    readonly status: string;
    /** 0 = domenica … 6 = sabato. */
    readonly weekday: number | null;
    readonly window: string | null;
    readonly mode: string | null;
    readonly startDate: string;
    readonly endDate: string | null;
    readonly perDeliveryMinor: number | null;
    readonly currency: string;
    /** `TERM`, `BUYER`, `SHOP` o `ACCOUNT_DELETED`. */
    readonly endReason: string | null;
    readonly createdAt: string;
    readonly skippedDates: readonly string[];
  }[];
  /** M7-2: le pause degli abbonamenti (anche quelle messe dalla fioreria). */
  readonly deliverySubscriptionPauses: readonly {
    readonly shop: string;
    readonly number: string;
    /** "AAAA-MM-GG": la prima consegna in pausa. */
    readonly from: string;
    /** "AAAA-MM-GG": il primo giorno fuori dalla pausa; null = finché non si riprende. */
    readonly until: string | null;
    /** `BUYER` (dal proprio conto) o `SHOP`. */
    readonly by: string;
    readonly createdAt: string;
    readonly endedAt: string | null;
  }[];
  /**
   * M7-2: i cambi che la fioreria ha proposto, con la risposta: il motivo del «no» c'è solo se l'ha
   * scritto la persona.
   */
  readonly deliverySubscriptionChanges: readonly {
    readonly shop: string;
    readonly number: string;
    readonly status: string;
    readonly sentAt: string;
    readonly answeredAt: string | null;
    readonly reason: string | null;
    readonly appliedAt: string | null;
    readonly totalBeforeMinor: number | null;
    readonly totalAfterMinor: number | null;
    readonly currency: string;
  }[];
  /** M5-2: i messaggi scritti sulle proprie richieste (senza le foto). */
  readonly serviceRequestMessages: readonly {
    readonly shop: string;
    readonly request: string;
    readonly sentAt: string;
    readonly text: string;
    readonly withPhoto: boolean;
  }[];
  /**
   * M8-1: «Mis fechas especiales», con il promemoria, la fioreria da cui è nata (se c'è ancora) e i
   * promemoria partiti.
   */
  readonly specialDates: readonly {
    /** `BIRTHDAY`, `ANNIVERSARY` o `CUSTOM`. */
    readonly type: string;
    readonly label: string | null;
    readonly personName: string | null;
    readonly month: number;
    readonly day: number;
    readonly year: number | null;
    readonly remind: boolean;
    readonly remindDaysBefore: number;
    readonly shop: string | null;
    readonly createdAt: string;
    readonly reminders: readonly {
      readonly date: string;
      /** `SENDING`, `SENT` o `FAILED`. */
      readonly status: string;
      readonly sentAt: string | null;
    }[];
  }[];
  /** M8-1: le fiorerie che possono mandare promozioni alla persona (con il suo consenso). */
  readonly shopPromotions: readonly {
    readonly shop: string;
    readonly since: string | null;
  }[];
  /** Floral Care (ADR-084): i contratti che la persona vede o ha visto nella pagina del cliente. */
  readonly floralCare: {
    readonly accesses: readonly {
      readonly shop: string;
      readonly customer: string;
      /** Il contratto, se l'accesso era solo per uno (SUS-0001). */
      readonly contract: string | null;
      readonly canSeeMoney: boolean;
      readonly since: string;
      readonly closedAt: string | null;
      readonly closedReason: string | null;
    }[];
    /** I messaggi scritti dalla persona nei fili dei contratti (ADR-084, blocco 5b). */
    readonly messages: readonly {
      readonly shop: string;
      readonly contract: string;
      readonly sentAt: string;
      readonly text: string;
      readonly withPhoto: boolean;
    }[];
    /** Le consultas della persona all'Asistente de plantas (ADR-085, blocco 6b). */
    readonly assistant: readonly {
      readonly shop: string;
      readonly contract: string;
      readonly askedAt: string;
      /** CARE = come curarla, PROBLEM = un problema. */
      readonly kind: string;
      readonly question: string;
      readonly answer: string;
    }[];
    /** M6-2a: le risposte della persona ai prezzi nuovi delle fiorerie. */
    readonly priceAnswers: readonly {
      readonly shop: string;
      readonly contract: string;
      readonly answeredAt: string;
      /** ACCEPTED o DECLINED. */
      readonly answer: string;
      readonly reason: string | null;
    }[];
    /** M6-3b: i pacchetti di consultas chiesti dalla persona, con la risposta della fioreria. */
    readonly assistantPacks: readonly {
      readonly shop: string;
      readonly contract: string;
      readonly requestedAt: string;
      readonly credits: number;
      readonly priceMinor: number;
      readonly currency: string;
      /** PENDING, APPROVED, DECLINED o CANCELLED. */
      readonly status: string;
      readonly decidedAt: string | null;
      readonly reason: string | null;
    }[];
  };
}

export async function exportBuyerData(ctx: BuyerContext): Promise<BuyerDataExport> {
  assertBuyer(ctx);
  return withUserContext(getDb(), ctx.userId, async (tx) => {
    const [
      user,
      profile,
      addresses,
      orders,
      careAccesses,
      careMessages,
      assistantAnswers,
      orderMessages,
      orderChangeAnswers,
      orderPaymentProofs,
      serviceRequests,
      serviceRequestMessages,
      carePriceAnswers,
      assistantPacks,
      specialDates,
      occasionShops,
      shopConsents,
      orderReviews,
      deliverySubscriptions,
      subscriptionPauses,
      subscriptionChanges,
    ] = await Promise.all([
      tx.user.findUniqueOrThrow({
        where: { id: ctx.userId },
        select: { name: true, email: true, locale: true, createdAt: true },
      }),
      tx.buyerProfile.findUnique({ where: { userId: ctx.userId }, select: { phone: true } }),
      // Tutti, anche quelli tolti dalla rubrica: sono dati che conserviamo.
      tx.buyerAddress.findMany({
        where: { userId: ctx.userId },
        orderBy: { createdAt: 'asc' },
        select: {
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
          status: true,
          createdAt: true,
        },
      }),
      buyerOrderRows(tx),
      tx.$queryRaw<
        {
          shop_name: string;
          customer_name: string;
          contract_number: number | null;
          can_see_money: boolean;
          created_at: Date;
          revoked_at: Date | null;
          revoked_reason: string | null;
        }[]
      >`SELECT * FROM app_buyer_care_access()`,
      tx.$queryRaw<
        {
          shop_name: string;
          contract_number: number;
          created_at: Date;
          body: string;
          has_photo: boolean;
        }[]
      >`SELECT * FROM app_buyer_care_messages()`,
      tx.$queryRaw<
        {
          shop_name: string;
          contract_number: number;
          created_at: Date;
          kind: string;
          question: string;
          answer: string;
        }[]
      >`SELECT * FROM app_buyer_assistant_answers()`,
      tx.$queryRaw<
        {
          shop_name: string;
          order_number: number;
          created_at: Date;
          body: string;
          has_photo: boolean;
          kind: string;
          answer: string | null;
        }[]
      >`SELECT * FROM app_buyer_order_messages()`,
      // M3-2: le risposte ai cambi proposti dalle fiorerie (l'ultima per ordine).
      tx.$queryRaw<
        {
          shop_name: string;
          order_number: number;
          answered_at: Date;
          status: string;
          decline_reason: string | null;
        }[]
      >`SELECT * FROM app_buyer_order_change_answers()`,
      // M3-3: le prove di pagamento (senza la foto).
      tx.$queryRaw<
        {
          shop_name: string;
          order_number: number;
          created_at: Date;
          amount_minor: number;
          currency: string;
          note: string | null;
          status: string;
          reject_reason: string | null;
        }[]
      >`SELECT * FROM app_buyer_order_payment_proofs()`,
      // M5: le richieste dei servizi (senza le foto).
      tx.$queryRaw<
        {
          shop_name: string;
          number: number;
          kind: string;
          service_name: string | null;
          status: string;
          created_at: Date;
          preferred_date: Date | null;
          city: string | null;
          budget_minor: number | null;
          currency: string;
          contact_phone: string;
          message: string | null;
          decline_reason: string | null;
          quote_decline_reason: string | null;
        }[]
      >`SELECT * FROM app_buyer_service_requests_export()`,
      // M5-2: i messaggi scritti sulle richieste (senza le foto).
      tx.$queryRaw<
        {
          shop_name: string;
          number: number;
          created_at: Date;
          body: string;
          has_photo: boolean;
        }[]
      >`SELECT * FROM app_buyer_service_request_messages()`,
      // M6-2a: le risposte ai prezzi nuovi di Floral Care.
      tx.$queryRaw<
        {
          shop_name: string;
          contract_number: number;
          answered_at: Date;
          answer: string;
          decline_reason: string | null;
        }[]
      >`SELECT * FROM app_buyer_care_price_answers()`,
      // M6-3b: i pacchetti dell'Asistente de plantas chiesti dalla persona.
      tx.$queryRaw<
        {
          shop_name: string;
          contract_number: number;
          created_at: Date;
          credits: number;
          price_minor: number;
          currency: string;
          status: string;
          decided_at: Date | null;
          decline_reason: string | null;
        }[]
      >`SELECT * FROM app_buyer_assistant_requests()`,
      // M8-1: le date speciali con i promemoria; la fioreria con la funzione (RLS su "Tenant").
      tx.buyerOccasion.findMany({
        where: { userId: ctx.userId },
        orderBy: [{ month: 'asc' }, { day: 'asc' }, { createdAt: 'asc' }],
        select: {
          id: true,
          type: true,
          label: true,
          personName: true,
          month: true,
          day: true,
          year: true,
          remind: true,
          remindDaysBefore: true,
          createdAt: true,
          reminders: {
            where: { userId: ctx.userId },
            orderBy: { occurrenceDate: 'asc' },
            select: { occurrenceDate: true, status: true, sentAt: true },
          },
        },
      }),
      tx.$queryRaw<{ occasion_id: string; shop_name: string }[]>`
        SELECT occasion_id, shop_name FROM app_buyer_occasion_shops()`,
      tx.$queryRaw<{ shop_name: string; consent_at: Date | null }[]>`
        SELECT shop_name, consent_at FROM app_buyer_shop_consents()`,
      // M8-2: le opinioni sugli ordini online, in tutte le fiorerie.
      tx.$queryRaw<
        {
          shop_name: string;
          order_number: number;
          created_at: Date;
          rating: number;
          comment: string | null;
          reply: string | null;
          status: string;
        }[]
      >`SELECT * FROM app_buyer_order_reviews()`,
      // M7-1: gli abbonamenti nati dalle proprie richieste, in tutte le fiorerie.
      tx.$queryRaw<
        {
          shop_name: string;
          number: number;
          request_number: number;
          status: string;
          weekday: number | null;
          window_start_minutes: number | null;
          window_end_minutes: number | null;
          fulfillment_mode: string | null;
          start_date: Date;
          end_date: Date | null;
          per_delivery_total_minor: number | null;
          currency: string;
          end_reason: string | null;
          created_at: Date;
          skipped_dates: Date[];
        }[]
      >`SELECT * FROM app_buyer_delivery_subscriptions()`,
      tx.$queryRaw<
        {
          shop_name: string;
          number: number;
          start_date: Date;
          resume_date: Date | null;
          created_by_kind: string;
          created_at: Date;
          ended_at: Date | null;
        }[]
      >`SELECT * FROM app_buyer_subscription_pauses()`,
      tx.$queryRaw<
        {
          shop_name: string;
          number: number;
          status: string;
          sent_at: Date;
          answered_at: Date | null;
          decline_reason: string | null;
          applied_at: Date | null;
          total_before_minor: number | null;
          total_after_minor: number | null;
          currency: string;
        }[]
      >`SELECT * FROM app_buyer_subscription_changes()`,
    ]);
    const shopOf = new Map(occasionShops.map((row) => [row.occasion_id, row.shop_name]));
    return {
      exportedAt: new Date().toISOString(),
      account: {
        name: user.name,
        email: user.email,
        language: user.locale,
        createdAt: user.createdAt.toISOString(),
        phone: profile?.phone ?? null,
      },
      addresses: addresses.map((address) => ({
        ...address,
        createdAt: address.createdAt.toISOString(),
      })),
      orders: orders.map((order) => ({
        shop: order.shop_name,
        number: formatOrderNumber(order.number),
        status: order.status,
        mode: order.fulfillment_mode,
        scheduledDate: order.scheduled_date
          ? order.scheduled_date.toISOString().slice(0, 10)
          : null,
        totalMinor: order.total_minor,
        currency: order.currency.trim(),
        createdAt: order.created_at.toISOString(),
      })),
      orderMessages: orderMessages.map((row) => ({
        shop: row.shop_name,
        order: formatOrderNumber(row.order_number),
        sentAt: row.created_at.toISOString(),
        text: row.body,
        withPhoto: row.has_photo,
        // M3-2: le risposte «Sí» / «No» alle domande della fioreria.
        ...(row.kind === 'ANSWER' ? { answer: row.answer } : {}),
      })),
      orderChangeAnswers: orderChangeAnswers.map((row) => ({
        shop: row.shop_name,
        order: formatOrderNumber(row.order_number),
        answeredAt: row.answered_at.toISOString(),
        answer: row.status,
        reason: row.decline_reason,
      })),
      orderPaymentProofs: orderPaymentProofs.map((row) => ({
        shop: row.shop_name,
        order: formatOrderNumber(row.order_number),
        sentAt: row.created_at.toISOString(),
        amountMinor: row.amount_minor,
        currency: row.currency.trim(),
        note: row.note,
        status: row.status,
        rejectReason: row.reject_reason,
      })),
      orderReviews: orderReviews.map((row) => ({
        shop: row.shop_name,
        order: formatOrderNumber(row.order_number),
        writtenAt: row.created_at.toISOString(),
        rating: row.rating,
        comment: row.comment,
        reply: row.reply,
        status: row.status,
      })),
      serviceRequests: serviceRequests.map((row) => ({
        shop: row.shop_name,
        number: formatServiceRequestNumber(row.number),
        kind: row.kind,
        service: row.service_name,
        status: row.status,
        sentAt: row.created_at.toISOString(),
        preferredDate: row.preferred_date ? row.preferred_date.toISOString().slice(0, 10) : null,
        city: row.city,
        budgetMinor: row.budget_minor,
        currency: row.currency.trim(),
        contactPhone: row.contact_phone,
        message: row.message,
        declineReason: row.decline_reason,
        quoteDeclineReason: row.quote_decline_reason,
      })),
      deliverySubscriptions: deliverySubscriptions.map((row) => ({
        shop: row.shop_name,
        number: formatSubscriptionNumber(row.number),
        request: formatServiceRequestNumber(row.request_number),
        status: row.status,
        weekday: row.weekday,
        window:
          row.window_start_minutes !== null && row.window_end_minutes !== null
            ? `${formatTimeOfDay(row.window_start_minutes)}-${formatTimeOfDay(row.window_end_minutes)}`
            : null,
        mode: row.fulfillment_mode,
        startDate: row.start_date.toISOString().slice(0, 10),
        endDate: row.end_date ? row.end_date.toISOString().slice(0, 10) : null,
        perDeliveryMinor: row.per_delivery_total_minor,
        currency: row.currency.trim(),
        endReason: row.end_reason,
        createdAt: row.created_at.toISOString(),
        skippedDates: row.skipped_dates.map((date) => date.toISOString().slice(0, 10)),
      })),
      deliverySubscriptionPauses: subscriptionPauses.map((row) => ({
        shop: row.shop_name,
        number: formatSubscriptionNumber(row.number),
        from: row.start_date.toISOString().slice(0, 10),
        until: row.resume_date ? row.resume_date.toISOString().slice(0, 10) : null,
        by: row.created_by_kind,
        createdAt: row.created_at.toISOString(),
        endedAt: row.ended_at ? row.ended_at.toISOString() : null,
      })),
      deliverySubscriptionChanges: subscriptionChanges.map((row) => ({
        shop: row.shop_name,
        number: formatSubscriptionNumber(row.number),
        status: row.status,
        sentAt: row.sent_at.toISOString(),
        answeredAt: row.answered_at ? row.answered_at.toISOString() : null,
        reason: row.decline_reason,
        appliedAt: row.applied_at ? row.applied_at.toISOString() : null,
        totalBeforeMinor: row.total_before_minor,
        totalAfterMinor: row.total_after_minor,
        currency: row.currency.trim(),
      })),
      serviceRequestMessages: serviceRequestMessages.map((row) => ({
        shop: row.shop_name,
        request: formatServiceRequestNumber(row.number),
        sentAt: row.created_at.toISOString(),
        text: row.body,
        withPhoto: row.has_photo,
      })),
      specialDates: specialDates.map((date) => ({
        type: date.type,
        label: date.label,
        personName: date.personName,
        month: date.month,
        day: date.day,
        year: date.year,
        remind: date.remind,
        remindDaysBefore: date.remindDaysBefore,
        shop: shopOf.get(date.id) ?? null,
        createdAt: date.createdAt.toISOString(),
        reminders: date.reminders.map((reminder) => ({
          date: reminder.occurrenceDate.toISOString().slice(0, 10),
          status: reminder.status,
          sentAt: reminder.sentAt ? reminder.sentAt.toISOString() : null,
        })),
      })),
      shopPromotions: shopConsents.map((row) => ({
        shop: row.shop_name,
        since: row.consent_at ? row.consent_at.toISOString() : null,
      })),
      floralCare: {
        accesses: careAccesses.map((row) => ({
          shop: row.shop_name,
          customer: row.customer_name,
          contract:
            row.contract_number === null ? null : formatSubscriptionNumber(row.contract_number),
          canSeeMoney: row.can_see_money,
          since: row.created_at.toISOString(),
          closedAt: row.revoked_at ? row.revoked_at.toISOString() : null,
          closedReason: row.revoked_reason,
        })),
        messages: careMessages.map((row) => ({
          shop: row.shop_name,
          contract: formatSubscriptionNumber(row.contract_number),
          sentAt: row.created_at.toISOString(),
          text: row.body,
          withPhoto: row.has_photo,
        })),
        assistant: assistantAnswers.map((row) => ({
          shop: row.shop_name,
          contract: formatSubscriptionNumber(row.contract_number),
          askedAt: row.created_at.toISOString(),
          kind: row.kind,
          question: row.question,
          answer: row.answer,
        })),
        priceAnswers: carePriceAnswers.map((row) => ({
          shop: row.shop_name,
          contract: formatSubscriptionNumber(row.contract_number),
          answeredAt: row.answered_at.toISOString(),
          answer: row.answer,
          reason: row.decline_reason,
        })),
        assistantPacks: assistantPacks.map((row) => ({
          shop: row.shop_name,
          contract: formatSubscriptionNumber(row.contract_number),
          requestedAt: row.created_at.toISOString(),
          credits: row.credits,
          priceMinor: row.price_minor,
          currency: row.currency.trim(),
          status: row.status,
          decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
          reason: row.decline_reason,
        })),
      },
    };
  });
}

/**
 * Cosa impedisce di eliminare da soli il conto (vuoto = si può). Lo usano la pagina, per spiegarlo,
 * e la cancellazione stessa, che lo ricontrolla subito prima di cancellare.
 */
export async function getBuyerAccountDeletionBlockers(
  ctx: Pick<BuyerContext, 'userId'>,
): Promise<BuyerAccountDeletionBlocker[]> {
  if (!isUuid(ctx.userId)) throw new TypeError('BuyerContext senza un utente valido');
  return withUserContext(getDb(), ctx.userId, async (tx) => {
    const [memberships, user, orders] = await Promise.all([
      // Anche quelle disattivate: il conto regge la storia della fioreria.
      tx.membership.count({ where: { userId: ctx.userId } }),
      tx.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { platformRole: true } }),
      buyerOrderRows(tx),
    ]);
    return buyerAccountDeletionBlockers({
      memberships,
      platformRole: user.platformRole,
      // Gli ordini di una fioreria sospesa (ADR-099) o in eliminazione non trattengono il conto: la
      // pagina dell'ordine non si apre più e la fioreria non li porta avanti.
      orderStatuses: orders.filter((order) => order.shop_active).map((order) => order.status),
    });
  });
}

/**
 * Registro (di piattaforma, senza dati personali) della cancellazione di un conto cliente: lo
 * chiama l'autenticazione dopo aver cancellato la persona.
 */
export async function recordBuyerAccountDeleted(userId: string): Promise<void> {
  await recordPlatformSecurityEvent({
    action: AUDIT_ACTIONS.platformBuyerAccountDeleted,
    actorUserId: userId,
    entityType: 'User',
    entityId: userId,
  });
}
