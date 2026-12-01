/**
 * Percorsi dell'app (fase 0, PLATFORM_PLAN §5): ogni URL della fioreria si scrive QUI, una volta
 * sola, e serve per link, redirect, revalidate e immagini. Così un percorso che cambia si cambia
 * in un punto e nessun link resta indietro.
 *
 * Modulo puro (client e server, nessuna dipendenza): gli ID vanno nel percorso codificati, i
 * valori della query passano da `URLSearchParams`.
 */

/** Valori della query: `undefined`, `null`, `false` e `''` non compaiono; `true` diventa `1`. */
export type QueryValues = Readonly<Record<string, string | number | boolean | null | undefined>>;

/** Aggiunge la query al percorso (nell'ordine delle chiavi), solo se c'è qualcosa da aggiungere. */
export function withQuery(path: string, query?: QueryValues): string {
  if (!query) return path;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null || value === false || value === '') continue;
    params.set(key, value === true ? '1' : String(value));
  }
  const search = params.toString();
  return search ? `${path}?${search}` : path;
}

/** Varianti delle foto del catalogo (`lib/image-response.ts`, ADR-033). */
export type CatalogPhotoSize = 'full' | 'thumb' | 'cutout' | 'cutout-thumb';
/** Varianti delle foto di "Mis ramos". */
export type ReferencePhotoSize = 'full' | 'thumb';

const segment = encodeURIComponent;

/** Percorso della variante: la versione grande non porta `?size`. */
function sized(path: string, size: string): string {
  return size === 'full' ? path : withQuery(path, { size });
}

/** Scheda, ricerca, ordine, pagina e occasione della vetrina (M1). */
export interface StorefrontLinkQuery {
  readonly categoria?: string;
  /** Occasione (M1-2), col nome in spagnolo: `cumpleanos`. */
  readonly ocasion?: string;
  readonly q?: string;
  readonly orden?: string;
  readonly pagina?: number;
}

/**
 * Indirizzo di una vista della vetrina: i valori predefiniti (ordine consigliato, prima pagina) non
 * vanno nell'indirizzo, così ogni vista ha un solo link. Vale per la vetrina pubblica e per
 * l'anteprima della fioreria (M1-2).
 */
function storefrontHref(base: string, query?: StorefrontLinkQuery): string {
  return withQuery(base, {
    categoria: query?.categoria,
    ocasion: query?.ocasion,
    q: query?.q,
    orden: query?.orden === 'recomendados' ? undefined : query?.orden,
    pagina: query?.pagina && query.pagina > 1 ? query.pagina : undefined,
  });
}

/** Tutti i percorsi di una fioreria, a partire dallo slug dell'URL. */
export function tenantRoutes(slug: string) {
  const home = `/app/${segment(slug)}`;
  const catalog = `${home}/catalog`;
  const customers = `${home}/customers`;
  const quotes = `${home}/quotes`;
  const orders = `${home}/orders`;
  const builder = `${home}/builder`;
  const inventory = `${home}/inventory`;
  const settings = `${home}/settings`;
  const subscriptions = `${home}/subscriptions`;
  const agenda = `${home}/agenda`;

  return {
    home,
    catalog: {
      list: (query?: QueryValues) => withQuery(catalog, query),
      new: `${catalog}/new`,
      /** Passi dopo la creazione guidata: foto, poi "listo" (`{ step: 'done' }`). */
      added: (itemId: string, query?: { readonly step?: 'done' }) =>
        withQuery(`${catalog}/new/${segment(itemId)}`, query),
      item: (itemId: string, query?: QueryValues) =>
        withQuery(`${catalog}/${segment(itemId)}`, query),
      photo: (photoId: string, size: CatalogPhotoSize = 'full') =>
        sized(`${catalog}/photos/${segment(photoId)}`, size),
    },
    /** Reportes (ADR-080): `mes` = AAAA-MM oppure `ano` = AAAA; senza = il mese di oggi. */
    reports: (query?: { readonly mes?: string; readonly ano?: string }) =>
      withQuery(`${home}/reports`, query),
    /** M8-2: Report → «Negozio online», stesso mese o anno dei Report. */
    reportsOnline: (query?: { readonly mes?: string; readonly ano?: string }) =>
      withQuery(`${home}/reports/online`, query),
    /** M7-2: Report → «Abbonamenti» (stesso mese o anno dei Report). */
    reportsSubscriptions: (query?: { readonly mes?: string; readonly ano?: string }) =>
      withQuery(`${home}/reports/subscriptions`, query),
    /** ADR-103: Report → «Margini» (per prodotto e per ordine), stesso mese o anno dei Report. */
    reportsMargins: (query?: { readonly mes?: string; readonly ano?: string }) =>
      withQuery(`${home}/reports/margins`, query),
    /** ADR-103: Report → «Preventivi» (dal preventivo all'ordine). */
    reportsQuotes: (query?: { readonly mes?: string; readonly ano?: string }) =>
      withQuery(`${home}/reports/quotes`, query),
    /** ADR-103: Report → «Clienti» (nuovi, che tornano, valore). */
    reportsCustomers: (query?: { readonly mes?: string; readonly ano?: string }) =>
      withQuery(`${home}/reports/customers`, query),
    /** ADR-103: «Scarica CSV» di una tabella dei Report (`sales`, `products`, `orders`…). */
    reportsExport: (kind: string, query?: { readonly mes?: string; readonly ano?: string }) =>
      withQuery(`${home}/reports/export/${segment(kind)}`, query),
    /** ADR-096: «Le mie notifiche» di chi è collegato (il riassunto del giorno per email). */
    notifications: `${home}/notifications`,
    /** Calendario delle date speciali dei clienti (`view`: month, week, day, agenda). */
    calendar: (query?: { readonly view?: string; readonly date?: string }) =>
      withQuery(`${home}/calendar`, query),
    promotions: {
      /** Promo delle date speciali: sconto dell'email automatica (ADR-047). */
      home: `${home}/promotions`,
      /** Registro degli sconti inviati, con ricerca per codice (ADR-048). */
      discounts: (query?: QueryValues) => withQuery(`${home}/promotions/discounts`, query),
    },
    customers: {
      list: (query?: QueryValues) => withQuery(customers, query),
      new: `${customers}/new`,
      detail: (customerId: string, query?: QueryValues) =>
        withQuery(`${customers}/${segment(customerId)}`, query),
      /** Estado de cuenta di Floral Care (ADR-082): tutte le sedi, cargos e pagamenti. */
      statement: (customerId: string) => `${customers}/${segment(customerId)}/statement`,
      /** Import da CSV (ADR-070): caricamento del file, poi anteprima e risultato. */
      import: {
        new: `${customers}/import`,
        detail: (importId: string) => `${customers}/import/${segment(importId)}`,
      },
    },
    quotes: {
      list: (query?: QueryValues) => withQuery(quotes, query),
      /** Nuova cotización, eventualmente per un cliente o da un disegno del Diseñador. */
      new: (query?: { readonly customerId?: string; readonly configurationId?: string | null }) =>
        withQuery(`${quotes}/new`, query),
      detail: (quoteId: string) => `${quotes}/${segment(quoteId)}`,
      /** "Convertir en pedido": dati di consegna e tarjeta per un preventivo accettato. */
      toOrder: (quoteId: string) => `${quotes}/${segment(quoteId)}/order`,
      /** Immagine del ramo di una riga (`download`: si scarica, per allegarla su WhatsApp). */
      lineImage: (quoteId: string, lineId: string, options?: { readonly download?: boolean }) =>
        withQuery(`${quotes}/${segment(quoteId)}/lines/${segment(lineId)}/image`, {
          download: options?.download,
        }),
    },
    orders: {
      /** Elenco (`when`: upcoming, today, tomorrow, week, past, all, drafts; `status`; `unpaid`). */
      list: (query?: QueryValues) => withQuery(orders, query),
      /** "Nuevo pedido", eventualmente per un cliente o con il ramo di un disegno del Diseñador. */
      new: (query?: { readonly customerId?: string; readonly configurationId?: string | null }) =>
        withQuery(`${orders}/new`, query),
      /** Il giorno: ordini per fascia e Producción del día (`date` = AAAA-MM-GG, senza = oggi). */
      day: (query?: { readonly date?: string }) => withQuery(`${orders}/day`, query),
      /** M3-3: «Stampa le comande» del giorno (una per pagina). */
      dayTickets: (query?: { readonly date?: string }) => withQuery(`${orders}/day/tickets`, query),
      /** M3-3: «Stampa i biglietti» del giorno (più biglietti per foglio). */
      dayCards: (query?: { readonly date?: string }) => withQuery(`${orders}/day/cards`, query),
      /** Ruta del día: consegne in ordine di fascia (`mine`: solo le proprie). */
      route: (query?: { readonly date?: string; readonly mine?: boolean }) =>
        withQuery(`${orders}/route`, query),
      /** Producción del día da stampare. */
      production: (query?: { readonly date?: string }) => withQuery(`${orders}/production`, query),
      /** Il mese con gli ordini per giorno (`month` = AAAA-MM). */
      calendar: (query?: { readonly month?: string }) => withQuery(`${orders}/calendar`, query),
      /** Scheda dell'ordine; per un borrador `{ step: 'delivery' }` apre il passo della consegna. */
      detail: (orderId: string, query?: QueryValues) =>
        withQuery(`${orders}/${segment(orderId)}`, query),
      /** Foto del ramo finito (prova di consegna; `thumb` = miniatura). */
      photo: (orderId: string, options?: { readonly thumb?: boolean; readonly v?: string }) =>
        withQuery(`${orders}/${segment(orderId)}/photo`, {
          size: options?.thumb ? 'thumb' : undefined,
          v: options?.v,
        }),
      /** Tarjeta da stampare (formato biglietto). */
      card: (orderId: string) => `${orders}/${segment(orderId)}/card`,
      /** Immagine del ramo di una riga (`download`: si scarica, per allegarla su WhatsApp). */
      lineImage: (orderId: string, lineId: string, options?: { readonly download?: boolean }) =>
        withQuery(`${orders}/${segment(orderId)}/lines/${segment(lineId)}/image`, {
          download: options?.download,
        }),
      /** I messaggi con chi ha fatto l'ordine online (M3, `mensajes`: pagine da mostrare). */
      thread: (orderId: string, query?: QueryValues) =>
        `${withQuery(`${orders}/${segment(orderId)}`, query)}#mensajes`,
      /** La foto di un messaggio dell'ordine (`thumb` = miniatura). */
      messagePhoto: (orderId: string, messageId: string, options?: { readonly thumb?: boolean }) =>
        withQuery(`${orders}/${segment(orderId)}/messages/photos/${segment(messageId)}`, {
          size: options?.thumb ? 'thumb' : undefined,
        }),
      /** M3-3: le schede dei pagamenti, delle prove e dei contanti dell'ordine. */
      payments: (orderId: string) => `${orders}/${segment(orderId)}#pagos`,
      /** M3-3: la foto di una prova di pagamento (`thumb` = miniatura). */
      proofPhoto: (orderId: string, proofId: string, options?: { readonly thumb?: boolean }) =>
        withQuery(`${orders}/${segment(orderId)}/proofs/${segment(proofId)}`, {
          size: options?.thumb ? 'thumb' : undefined,
        }),
      /** M8-2: l'opinione del cliente nella pagina dell'ordine (l'email ai gestori porta qui). */
      review: (orderId: string) => `${orders}/${segment(orderId)}#opinion`,
      /** M8-2: Ordini → «Opinioni» (`filtro`: all, to_answer, reported; `pagina`). */
      reviews: (query?: { readonly filtro?: string; readonly pagina?: string }) =>
        withQuery(`${orders}/reviews`, query),
      /** M7-1: Ordini → «Abbonamenti» (`filter`: active, ended; `q`; `page`). */
      subscriptions: (query?: QueryValues) => withQuery(`${orders}/subscriptions`, query),
      /** M7-1: la pagina «Abbonamento SUS-0012» (prossime consegne, salti, ordini nati). */
      subscription: (subscriptionId: string) =>
        `${orders}/subscriptions/${segment(subscriptionId)}`,
      /** M7-1: «Trasforma in abbonamento» dal preventivo accettato con il piano della settimana. */
      newSubscription: (quoteId: string) =>
        withQuery(`${orders}/subscriptions/new`, { quote: quoteId }),
      /** M7-2: «Cambia l'abbonamento» (voci, prezzi, fascia, consegna o ritiro). */
      subscriptionChange: (subscriptionId: string) =>
        `${orders}/subscriptions/${segment(subscriptionId)}/change`,
    },
    /** Inventario (ADR-060): existencias, prodotti da controllare, scheda e movimenti. */
    inventory: {
      /** Existencias (`q`, `status`: LOW | OUT, `archived`, `page`). */
      list: (query?: QueryValues) => withQuery(inventory, query),
      /** "Elegir productos": prodotti del catalogo da cominciare a controllare. */
      start: (query?: QueryValues) => withQuery(`${inventory}/start`, query),
      item: (inventoryItemId: string, query?: QueryValues) =>
        withQuery(`${inventory}/${segment(inventoryItemId)}`, query),
      /** Tutti i movimenti (`kind`, `page`). */
      movements: (query?: QueryValues) => withQuery(`${inventory}/movements`, query),
      /** Compras al mayorista (ADR-061): elenco (`q`, `page`), nuova, scheda. */
      purchases: (query?: QueryValues) => withQuery(`${inventory}/purchases`, query),
      /** Nuova compra; da "Por pedir" con `proveedor` e `productos` già scelti (ADR-081). */
      newPurchase: (query?: QueryValues) => withQuery(`${inventory}/purchases/new`, query),
      /** "Por pedir" (ADR-081): cosa sta finendo, per proveedor habitual. */
      restock: () => `${inventory}/restock`,
      purchase: (entryId: string, query?: QueryValues) =>
        withQuery(`${inventory}/purchases/${segment(entryId)}`, query),
      /** Proveedores (`archived=1` per vedere anche gli archiviati). */
      suppliers: (query?: QueryValues) => withQuery(`${inventory}/suppliers`, query),
      /** Apartados (ADR-062): elenco (`view`, `q`, `page`), nuovo (`item` preselezionato), scheda. */
      reservations: (query?: QueryValues) => withQuery(`${inventory}/reservations`, query),
      newReservation: (query?: QueryValues) => withQuery(`${inventory}/reservations/new`, query),
      reservation: (reservationId: string, query?: QueryValues) =>
        withQuery(`${inventory}/reservations/${segment(reservationId)}`, query),
    },
    /** Floral Care (ADR-075): i contratti di cura delle piante con i clienti. */
    subscriptions: {
      /** Elenco (`view`: active, draft, closed; `q`; `page`). */
      list: (query?: QueryValues) => withQuery(subscriptions, query),
      /**
       * Nuovo contratto: con il cliente il modulo, senza la scelta del cliente; `address` sceglie
       * la sede (M5-2: dalla richiesta di Floral Care).
       */
      new: (customerId?: string, query?: { readonly address?: string }) =>
        withQuery(`${subscriptions}/new`, { customer: customerId, address: query?.address }),
      detail: (subscriptionId: string, query?: QueryValues) =>
        withQuery(`${subscriptions}/${segment(subscriptionId)}`, query),
      /**
       * M6-2b: le fasce di un giorno con il posto, in JSON, per il calendario delle date
       * (`date` AAAA-MM-GG, `seats`, `subscription` per sapere se il contratto ha già quel giorno).
       */
      dateSlots: (query?: {
        readonly date: string;
        readonly seats?: string;
        readonly subscription?: string;
      }) => withQuery(`${subscriptions}/date-slots`, query),
      /** La scheda «Piante» del contratto (M6-2a: «Correggi le piante» dalla visita). */
      plants: (subscriptionId: string) => `${subscriptions}/${segment(subscriptionId)}#piante`,
      /** Modifica della bozza (stesso modulo della creazione). */
      edit: (subscriptionId: string) => `${subscriptions}/${segment(subscriptionId)}/edit`,
      /** Cobros (ADR-082): `view` (open, overdue, paid, credit), `month` (AAAA-MM), `q`, `page`. */
      charges: (query?: QueryValues) => withQuery(`${subscriptions}/charges`, query),
      /** Un cargo del contratto: righe, pagamenti, stampa. */
      charge: (subscriptionId: string, chargeId: string) =>
        `${subscriptions}/${segment(subscriptionId)}/charges/${segment(chargeId)}`,
      /** «Mensajes» (ADR-084): i fili dei contratti, prima quelli da leggere (`page`). */
      messages: (query?: QueryValues) => withQuery(`${subscriptions}/messages`, query),
      /** Il filo nella pagina del contratto (`mensajes`: pagine da mostrare). */
      thread: (subscriptionId: string, query?: QueryValues) =>
        `${withQuery(`${subscriptions}/${segment(subscriptionId)}`, query)}#mensajes`,
      /** La foto di un messaggio (`thumb` = miniatura). */
      messagePhoto: (
        subscriptionId: string,
        photoId: string,
        options?: { readonly thumb?: boolean },
      ) =>
        withQuery(
          `${subscriptions}/${segment(subscriptionId)}/messages/photos/${segment(photoId)}`,
          { size: options?.thumb ? 'thumb' : undefined },
        ),
    },
    /** Agenda dei lavori (ADR-075): il giorno con visite e consegne, il mese, le visite da riprogrammare. */
    agenda: {
      day: (query?: { readonly date?: string }) => withQuery(agenda, query),
      month: (query?: { readonly month?: string }) => withQuery(`${agenda}/month`, query),
      toReschedule: `${agenda}/reschedule`,
      /** Visite mancate per il cliente da recuperare con una visita gratis (ADR-082, blocco 3b). */
      toRecover: `${agenda}/recover`,
      /** Una visita: la visita dal telefono (ADR-078), spostarla, cancellarla, assegnarla. */
      visit: (visitId: string) => `${agenda}/visits/${segment(visitId)}`,
      /** Una foto della visita (`thumb` = miniatura). */
      visitPhoto: (visitId: string, photoId: string, options?: { readonly thumb?: boolean }) =>
        withQuery(`${agenda}/visits/${segment(visitId)}/photos/${segment(photoId)}`, {
          size: options?.thumb ? 'thumb' : undefined,
        }),
      /** Ruta del día con consegne e visite (`mine`: solo le proprie). */
      route: (query?: { readonly date?: string; readonly mine?: boolean }) =>
        withQuery(`${agenda}/route`, query),
      /** Avvisi della squadra per chi gestisce (reposición, extra, altro). */
      followUps: (query?: { readonly view?: 'resolved' }) =>
        withQuery(`${agenda}/follow-ups`, query),
      /** Blocco 4 (ADR-083): i giorni bloccati, il cambio di persona e i giorni di punta. */
      blocks: `${agenda}/blocks`,
      /** "Bloquear días": il modulo e l'anteprima (`preview=1` con i campi nella query). */
      newBlock: (query?: QueryValues) => withQuery(`${agenda}/blocks/new`, query),
      /** Un blocco: le visite che ha spostato o cancellato e gli avvisi (`created=1` appena fatto). */
      block: (blockId: string, query?: QueryValues) =>
        withQuery(`${agenda}/blocks/${segment(blockId)}`, query),
    },
    builder: {
      list: (query?: QueryValues) => withQuery(builder, query),
      new: `${builder}/new`,
      design: (configurationId: string, query?: QueryValues) =>
        withQuery(`${builder}/${segment(configurationId)}`, query),
      /** Boceto del disegno: `version` cambia con il boceto, quindi la cache del browser è sicura. */
      sketch: (configurationId: string, version: string | number) =>
        withQuery(`${builder}/${segment(configurationId)}/sketch`, { v: version }),
      /** Un'immagine dell'IA: `thumb` per gli elenchi (ADR-098), `download` per scaricarla. */
      preview: (jobId: string, size: ReferencePhotoSize | 'download' = 'full') =>
        size === 'download'
          ? withQuery(`${builder}/previews/${segment(jobId)}`, { download: 1 })
          : sized(`${builder}/previews/${segment(jobId)}`, size),
      /** «Tutte le versioni» del disegno (ADR-098). */
      versions: (configurationId: string) => `${builder}/${segment(configurationId)}/versions`,
      references: `${builder}/references`,
      referencePhoto: (referenceId: string, size: ReferencePhotoSize = 'full') =>
        sized(`${builder}/references/${segment(referenceId)}`, size),
      /** Foto vera del ramo di un disegno (ADR-052), stesse varianti di "Mis ramos". */
      photo: (photoId: string, size: ReferencePhotoSize = 'full') =>
        sized(`${builder}/photos/${segment(photoId)}`, size),
    },
    settings: {
      general: settings,
      team: `${settings}/team`,
      plan: `${settings}/plan`,
      /** "Mi tienda en línea" (ADR-065). */
      store: `${settings}/store`,
      /** Offerta di Floral Care: tariffe, servizi, fasce di uscita (ADR-075). */
      care: `${settings}/floral-care`,
      /** "Eliminar florería" (ADR-074), solo per il titolare. */
      deleteShop: `${settings}/delete`,
      /** ZIP con i dati della fioreria (ADR-079), solo per il titolare. */
      exportData: `${settings}/export`,
      /** Anteprima di logo o copertina nelle impostazioni (`v` = ID attuale, contro la cache). */
      storeImage: (kind: 'LOGO' | 'COVER', imageId: string) =>
        withQuery(`${settings}/store/image/${kind === 'LOGO' ? 'logo' : 'cover'}`, { v: imageId }),
      /** «Anteprima» della vetrina (M1-2): come la vedranno i clienti, anche non pubblicata. */
      storePreview: (query?: StorefrontLinkQuery) =>
        storefrontHref(`${settings}/store/preview`, query),
      storePreviewItem: (itemId: string, query?: ItemLinkQuery) =>
        withQuery(`${settings}/store/preview/p/${segment(itemId)}`, { tamano: query?.tamano }),
      /** «Servizi in vetrina» (M5): i quattro predefiniti e quelli della fioreria. */
      storeServices: `${settings}/store/services`,
      /**
       * Un servizio: `key` è l'ID di un servizio, o il tipo di un predefinito anche mai salvato
       * (`event`, `venue`, `weekly`, `care`).
       */
      storeService: (key: string) => `${settings}/store/services/${segment(key)}`,
      /** Una foto di un servizio (`thumb` = miniatura). */
      storeServicePhoto: (photoId: string, size: ReferencePhotoSize = 'full') =>
        sized(`${settings}/store/services/photos/${segment(photoId)}`, size),
    },
    /** «Richieste» (M5): le richieste dei servizi arrivate dalla vetrina (`filter`, `page`). */
    requests: {
      list: (query?: QueryValues) => withQuery(`${home}/requests`, query),
      detail: (requestId: string) => `${home}/requests/${segment(requestId)}`,
      /** M5-2: i messaggi della richiesta (`mensajes` = quante pagine). */
      thread: (requestId: string, query?: QueryValues) =>
        `${withQuery(`${home}/requests/${segment(requestId)}`, query)}#mensajes`,
      /** M5-2: la foto di un messaggio della richiesta (`thumb` = miniatura). */
      messagePhoto: (
        requestId: string,
        messageId: string,
        options?: { readonly thumb?: boolean },
      ) =>
        withQuery(`${home}/requests/${segment(requestId)}/messages/photos/${segment(messageId)}`, {
          size: options?.thumb ? 'thumb' : undefined,
        }),
      /** Una foto di ispirazione della richiesta (`thumb` = miniatura). */
      photo: (requestId: string, photoId: string, options?: { readonly thumb?: boolean }) =>
        withQuery(`${home}/requests/${segment(requestId)}/photos/${segment(photoId)}`, {
          size: options?.thumb ? 'thumb' : undefined,
        }),
    },
  } as const;
}

export type TenantRoutes = ReturnType<typeof tenantRoutes>;

/** Conto del cliente del marketplace (blocco C1): di piattaforma, senza fioreria nel percorso. */
/** Ingresso nell'app del fiorista: scelta della fioreria e fiorerie in eliminazione (ADR-074). */
export const appRoutes = {
  home: '/app',
} as const;

export const accountRoutes = {
  home: '/cuenta',
  /** "Descargar mis datos" (diritto di accesso, ADR-068). */
  data: '/cuenta/datos',
  /** Conferma della cancellazione dal link dell'email (`token`). */
  deleteConfirm: (token?: string) => withQuery('/cuenta/eliminar', { token }),
  /** Dopo la cancellazione: pagina pubblica (non c'è più una sessione). */
  deleted: '/cuenta-eliminada',
  /** Floral Care, la pagina del cliente (ADR-084): i contratti che la persona vede. */
  care: careAccountRoutes(),
  /** Gli ordini online della persona (M3, ADR-088): la pagina di ognuno, i messaggi, le foto. */
  orders: orderAccountRoutes(),
  /** Le richieste dei servizi (M5, ADR-089): «Mis solicitudes», la pagina, le foto. */
  requests: requestAccountRoutes(),
  /** M8-1: «Mis fechas especiales» (lo stesso indirizzo è nel promemoria di `@floral/core`). */
  dates: '/cuenta/fechas',
  /** M8-1: «Promociones de tus florerías», nella pagina del conto. */
  promotions: '/cuenta#promociones',
} as const;

/**
 * M8-1: il «no» al promemoria di una data, dal link firmato dell'email (pagina con la conferma e
 * il POST con un clic). Gli stessi indirizzi li costruisce `buyerReminderOffUrls` di `@floral/core`.
 */
export const reminderRoutes = {
  page: (token: string) => `/recordatorios/${segment(token)}`,
  oneClick: (token: string) => `/api/recordatorios/${segment(token)}`,
} as const;

/**
 * ADR-096: «Ya no quiero este resumen» dal riassunto del giorno della squadra (pagina con il
 * pulsante e clic unico, RFC 8058). Gli stessi percorsi li scrive il core nell'email
 * (`dailySummaryOffUrls`).
 */
export const dailySummaryOffRoutes = {
  page: (token: string) => `/avisos/${segment(token)}`,
  oneClick: (token: string) => `/api/avisos/${segment(token)}`,
} as const;

function requestAccountRoutes() {
  const home = '/cuenta/solicitudes';
  return {
    /** «Mis solicitudes», nella pagina del conto. */
    list: '/cuenta#solicitudes',
    /** La pagina della richiesta (`enviada=1`: appena mandata). */
    detail: (requestId: string, query?: QueryValues) =>
      withQuery(`${home}/${segment(requestId)}`, query),
    /** Una foto di ispirazione della propria richiesta (`thumb` = miniatura). */
    photo: (requestId: string, photoId: string, options?: { readonly thumb?: boolean }) =>
      withQuery(`${home}/${segment(requestId)}/foto/${segment(photoId)}`, {
        size: options?.thumb ? 'thumb' : undefined,
      }),
    /** M5-2: i messaggi con la fioreria (`mensajes` = quante pagine). */
    thread: (requestId: string, query?: QueryValues) =>
      `${withQuery(`${home}/${segment(requestId)}`, query)}#mensajes`,
    /** M5-2: la foto di un messaggio della propria richiesta (`thumb` = miniatura). */
    messagePhoto: (requestId: string, messageId: string, options?: { readonly thumb?: boolean }) =>
      withQuery(`${home}/${segment(requestId)}/mensajes/foto/${segment(messageId)}`, {
        size: options?.thumb ? 'thumb' : undefined,
      }),
  };
}

function orderAccountRoutes() {
  const home = '/cuenta/pedidos';
  const detail = (orderId: string, query?: QueryValues) =>
    withQuery(`${home}/${segment(orderId)}`, query);
  return {
    /** «Mis pedidos», nella pagina del conto. */
    list: '/cuenta#pedidos',
    detail,
    /** I messaggi con la fioreria (`mensajes`: pagine da mostrare). */
    thread: (orderId: string, query?: QueryValues) => `${detail(orderId, query)}#mensajes`,
    /** La foto di un messaggio (`thumb` = miniatura). */
    messagePhoto: (orderId: string, messageId: string, options?: { readonly thumb?: boolean }) =>
      withQuery(`${home}/${segment(orderId)}/mensajes/foto/${segment(messageId)}`, {
        size: options?.thumb ? 'thumb' : undefined,
      }),
    /** M3-3: la scheda «Pagos» (prove di pagamento e rimborsi). */
    payments: (orderId: string) => `${detail(orderId)}#pagos`,
    /** M3-3: la foto di una propria prova di pagamento (`thumb` = miniatura). */
    proofPhoto: (orderId: string, proofId: string, options?: { readonly thumb?: boolean }) =>
      withQuery(`${home}/${segment(orderId)}/comprobantes/${segment(proofId)}`, {
        size: options?.thumb ? 'thumb' : undefined,
      }),
    /** L'immagine del ramo di una riga. */
    lineImage: (orderId: string, lineId: string) =>
      `${home}/${segment(orderId)}/imagen/${segment(lineId)}`,
    /** La foto del ramo consegnato (`thumb` = miniatura; `v` = la foto attuale, per la cache). */
    photo: (orderId: string, options?: { readonly thumb?: boolean; readonly v?: string }) =>
      withQuery(`${home}/${segment(orderId)}/foto`, {
        size: options?.thumb ? 'thumb' : undefined,
        v: options?.v,
      }),
    /** Il logo della fioreria dell'ordine (`v` = il logo attuale). */
    logo: (orderId: string, v: string) => withQuery(`${home}/${segment(orderId)}/logo`, { v }),
  };
}

function careAccountRoutes() {
  const home = '/cuenta/floral-care';
  const contract = (subscriptionId: string) => `${home}/${segment(subscriptionId)}`;
  const visit = (subscriptionId: string, visitId: string) =>
    `${contract(subscriptionId)}/visitas/${segment(visitId)}`;
  return {
    home,
    contract,
    charge: (subscriptionId: string, chargeId: string) =>
      `${contract(subscriptionId)}/cargos/${segment(chargeId)}`,
    /** Il resoconto di una visita fatta o "No se pudo". */
    visit,
    /** "Cambiar fecha" di una visita programmata. */
    changeDate: (subscriptionId: string, visitId: string) =>
      `${visit(subscriptionId, visitId)}/cambiar`,
    /** Una foto del contratto (`thumb` = miniatura). */
    photo: (subscriptionId: string, photoId: string, options?: { readonly thumb?: boolean }) =>
      withQuery(`${contract(subscriptionId)}/foto/${segment(photoId)}`, {
        size: options?.thumb ? 'thumb' : undefined,
      }),
    /**
     * Asistente de plantas (ADR-085): una consulta nuova o un caso già aperto (`caso`).
     */
    assistant: (subscriptionId: string, query?: { readonly caso?: string }) =>
      withQuery(`${contract(subscriptionId)}/asistente`, query),
    /** La foto di un caso dell'assistente (`thumb` = miniatura). */
    assistantPhoto: (
      subscriptionId: string,
      caseId: string,
      options?: { readonly thumb?: boolean },
    ) =>
      withQuery(`${contract(subscriptionId)}/asistente/foto/${segment(caseId)}`, {
        size: options?.thumb ? 'thumb' : undefined,
      }),
    /** L'invito della fioreria: si apre anche senza sessione. */
    invite: (token: string) => `${home}/invitacion/${segment(token)}`,
    /** I messaggi con la fioreria nella pagina del contratto (`mensajes`: pagine da mostrare). */
    thread: (subscriptionId: string, query?: QueryValues) =>
      `${withQuery(contract(subscriptionId), query)}#mensajes`,
  };
}

/** Sicurezza del conto (ADR-077): vale per tutti, fioristi e chi compra. */
export const securityRoutes = {
  /**
   * Verifica in due passaggi e dispositivi collegati. `requerida`: si arriva perché la verifica è
   * obbligatoria e la scadenza è passata; `volver`: dove tornare (percorso interno).
   */
  home: (query?: { readonly requerida?: boolean; readonly volver?: string }) =>
    withQuery('/seguridad', query),
  /** Secondo passaggio dell'accesso: il codice dell'app o un codice di respaldo. */
  verify: (next?: string) =>
    withQuery('/verificacion', { next: next === '/app' ? undefined : next }),
} as const;

/** I filtri dell'elenco delle fiorerie del pannello (`parsePlatformShopQuery`). */
export type PlatformShopsLinkQuery = {
  readonly q?: string;
  /** Stato della fioreria: ACTIVE, SUSPENDED, ARCHIVED. */
  readonly stato?: string;
  /** LIVE (vera) o DEMO. */
  readonly modo?: string;
  readonly pagina?: number;
};

/** Il filtro del registro del pannello (`parsePlatformLogQuery`). */
export type PlatformLogLinkQuery = {
  /** all, security, changes. */
  readonly tipo?: string;
  readonly pagina?: number;
};

/**
 * Il pannello della piattaforma (ADR-099): solo per l'amministratore della piattaforma, che lo usa
 * in italiano (gli indirizzi sono in italiano). Le schede si aprono per ID; l'email di una persona
 * non va mai nell'indirizzo («Cerca per email» è un POST).
 */
export const platformRoutes = {
  home: '/piattaforma',
  shops: (query?: PlatformShopsLinkQuery) => withQuery('/piattaforma/fiorerie', query),
  shop: (tenantId: string) => `/piattaforma/fiorerie/${segment(tenantId)}`,
  people: '/piattaforma/persone',
  person: (userId: string) => `/piattaforma/persone/${segment(userId)}`,
  reviews: '/piattaforma/opinioni',
  log: (query?: PlatformLogLinkQuery) => withQuery('/piattaforma/registro', query),
} as const;

/** Documenti legali (bozze finché non li rivede un avvocato, ADR-068). */
export const legalRoutes = {
  privacy: '/privacidad',
  terms: '/terminos',
  buyerTerms: '/terminos/compradores',
} as const;

/**
 * La destinazione dopo l'accesso è del conto cliente: login e registrazione parlano a chi compra
 * invece che alla fioreria.
 */
export function isAccountPath(path: string): boolean {
  return (
    path === accountRoutes.home ||
    path.startsWith(`${accountRoutes.home}/`) ||
    // Una tienda en línea, il suo prodotto o «Hacer pedido» (ADR-067; «Entrar» della vetrina,
    // M1-2): chi accede da lì sta comprando.
    /^\/f\/[^/?]+(?:[/?]|$)/.test(path)
  );
}

/**
 * «Ir al inicio» della pagina che non c'è (ADR-101): dentro l'area delle fiorerie (`/app/…`, anche
 * una fioreria che non c'è più o scritta male) si torna alle proprie fiorerie, altrove alla home di
 * chi compra.
 */
export function notFoundHomeHref(path: string): string {
  return path === appRoutes.home || path.startsWith(`${appRoutes.home}/`)
    ? appRoutes.home
    : buyerRoutes.home;
}

/**
 * Pagina pubblica della fioreria (marketplace, ADR-065): per chi compra, senza sessione. Vive fuori
 * da `/app`, quindi non sta in `tenantRoutes`.
 */
export function publicStoreRoutes(slug: string) {
  const home = `/f/${segment(slug)}`;
  const itemPath = (itemId: string) => `${home}/p/${segment(itemId)}`;
  /** Un prodotto; `tamano` = il tamaño scelto (M2-1). */
  const item = (itemId: string, query?: ItemLinkQuery) =>
    withQuery(itemPath(itemId), { tamano: query?.tamano });
  const service = (serviceId: string) => `${home}/servicios/${segment(serviceId)}`;
  const designer = `${home}/disena`;
  return {
    home,
    /** La vetrina con scheda, ricerca, ordine e pagina (M1). */
    storefront: (query?: StorefrontLinkQuery) => storefrontHref(home, query),
    item,
    /** Logo o copertina della tienda: l'ID attuale è nell'indirizzo. */
    image: (kind: 'LOGO' | 'COVER', imageId: string) =>
      `${home}/imagen/${kind === 'LOGO' ? 'logo' : 'portada'}/${segment(imageId)}`,
    /** "Hacer pedido" (ADR-067); `producto` = un prodotto già scelto. */
    checkout: (query?: QueryValues) => withQuery(`${home}/pedido`, query),
    /** «Pedir de nuevo» (M3): POST con `orderId`, rimette i prodotti nel carrello. */
    reorder: `${home}/pedido/repetir`,
    /** Foto di un prodotto visibile (`thumb` = miniatura). */
    photo: (itemId: string, photoId: string, options?: { readonly thumb?: boolean }) =>
      withQuery(`${itemPath(itemId)}/foto/${segment(photoId)}`, {
        size: options?.thumb ? 'thumb' : undefined,
      }),
    /** Un servizio in vetrina (M5) con il modulo della richiesta. */
    service,
    /** Foto di un servizio in vetrina (`thumb` = miniatura). */
    servicePhoto: (serviceId: string, photoId: string, options?: { readonly thumb?: boolean }) =>
      withQuery(`${service(serviceId)}/foto/${segment(photoId)}`, {
        size: options?.thumb ? 'thumb' : undefined,
      }),
    /** «Diseña tu ramo» (M9-1): la pagina per comporre il ramo. */
    designer,
    /** «Ver mi ramo»: prezzo, boceto e ricetta del disegno del cookie. */
    designerReview: `${designer}/ramo`,
    /** Il boceto del disegno del cookie; `v` cambia con il disegno (contro la cache del browser). */
    designerSketch: (version: string) => withQuery(`${designer}/boceto`, { v: version }),
    /** Foto di un articolo offerto in «Diseña tu ramo» (`thumb` = miniatura). */
    designerPhoto: (itemId: string, photoId: string, options?: { readonly thumb?: boolean }) =>
      withQuery(`${designer}/foto/${segment(itemId)}/${segment(photoId)}`, {
        size: options?.thumb ? 'thumb' : undefined,
      }),
    /** M8-2: le opinioni con un commento, a pagine (`pagina`). */
    reviews: (query?: { readonly pagina?: string }) => withQuery(`${home}/opiniones`, query),
  };
}

/** Pagine per chi compra (marketplace, ADR-066): home, ricerca e la pagina per i fioristi. */
export const buyerRoutes = {
  home: '/',
  florists: '/floristas',
  /** Ricerca: `ciudad`, oppure `lat`/`lng` (+ `dir` da mostrare), oppure `direccion` salvata. */
  search: (query?: QueryValues) => withQuery('/buscar', query),
  /**
   * Dalla ricerca alla tienda: segna che chi compra è arrivato da Gardelia (origine degli ordini,
   * fee D-24) e porta alla pagina della fioreria.
   */
  fromSearch: (slug: string, query?: { readonly ocasion?: string }) =>
    withQuery(`/buscar/ir/${segment(slug)}`, { ocasion: query?.ocasion }),
} as const;

/**
 * I link di una vetrina (M1-2): quelli pubblici per chi compra, o quelli dell'anteprima della
 * fioreria, che restano nell'app e prendono le foto dalle pagine private.
 */
/** La pagina di un prodotto con il tamaño scelto (M2-1, `?tamano=`). */
export interface ItemLinkQuery {
  readonly tamano?: string;
}

export interface StoreLinks {
  readonly home: string;
  readonly storefront: (query?: StorefrontLinkQuery) => string;
  readonly item: (itemId: string, query?: ItemLinkQuery) => string;
  readonly photo: (
    itemId: string,
    photoId: string,
    options?: { readonly thumb?: boolean },
  ) => string;
  readonly image: (kind: 'LOGO' | 'COVER', imageId: string) => string;
  readonly checkout: (query?: QueryValues) => string;
  /** M5: la pagina di un servizio in vetrina e le sue foto. */
  readonly service: (serviceId: string) => string;
  readonly servicePhoto: (
    serviceId: string,
    photoId: string,
    options?: { readonly thumb?: boolean },
  ) => string;
  /** M9-1: la pagina «Diseña tu ramo»; null nell'anteprima della fioreria (si apre solo dal vivo). */
  readonly designer: string | null;
  /** M8-2: «Ver todas» le opinioni (nell'anteprima, Ordini → «Opinioni» della fioreria). */
  readonly reviews: string;
}

export function publicStoreLinks(slug: string): StoreLinks {
  const routes = publicStoreRoutes(slug);
  return {
    home: routes.home,
    storefront: routes.storefront,
    item: routes.item,
    photo: routes.photo,
    image: routes.image,
    checkout: routes.checkout,
    service: routes.service,
    servicePhoto: routes.servicePhoto,
    designer: routes.designer,
    reviews: routes.reviews(),
  };
}

export function previewStoreLinks(tenantSlug: string): StoreLinks {
  const settings = tenantRoutes(tenantSlug).settings;
  const catalog = tenantRoutes(tenantSlug).catalog;
  return {
    home: settings.storePreview(),
    storefront: settings.storePreview,
    item: settings.storePreviewItem,
    photo: (_itemId, photoId, options) => catalog.photo(photoId, options?.thumb ? 'thumb' : 'full'),
    image: settings.storeImage,
    // In anteprima gli ordini sono spenti: il modulo non si apre.
    checkout: () => settings.storePreview(),
    // Un servizio dall'anteprima apre la sua scheda nelle Impostazioni, con le foto private.
    service: settings.storeService,
    servicePhoto: (_serviceId, photoId, options) =>
      settings.storeServicePhoto(photoId, options?.thumb ? 'thumb' : 'full'),
    designer: null,
    reviews: tenantRoutes(tenantSlug).orders.reviews(),
  };
}
