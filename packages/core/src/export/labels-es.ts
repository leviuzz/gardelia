/**
 * Testi dell'esportazione nella lingua del mercato (es-MX, ADR-079), come le email ai clienti:
 * sono i file del fiorista messicano, non l'interfaccia di chi li scarica. Gli stati usano le
 * stesse parole dell'app (`apps/web/messages/es-MX.json`). I tipi `Record` obbligano a tradurre
 * ogni valore nuovo di un enum.
 */
import type {
  AcquisitionSource,
  AssistantCreditKind,
  Availability,
  CareBlockAction,
  CareChargeLineKind,
  CareCreditReason,
  CareFrequency,
  CareMessageAuthor,
  CarePaymentKind,
  CarePaymentStatus,
  CarePortalInviteStatus,
  CarePortalRevokeReason,
  CareVisitStatus,
  CatalogItemType,
  CustomerSubscriptionKind,
  CustomerSubscriptionStatus,
  CustomerType,
  FulfillmentMode,
  InventoryEntryKind,
  MembershipRole,
  MembershipStatus,
  OccasionType,
  OrderPaymentKind,
  OrderPaymentStatus,
  OrderStatus,
  PaymentMethod,
  PlantSize,
  QuoteLineKind,
  QuoteStatus,
  RecordStatus,
  SaleUnit,
} from '@floral/db';
import {
  STOREFRONT_SERVICE_PRESET_NAMES_ES,
  formatTimeOfDay,
  type AcquisitionChannel,
  type QuoteOrigin,
  type QuoteOutcome,
  parseServiceRequestAnswers,
  type CareChargeStatus,
  type ContainerShape,
  type EventType,
  type ServiceDeclineReason,
  type ServiceRequestStatus,
  type StorefrontServiceKind,
  type VenueRecurrence,
  type VenueType,
  type WeeklyDuration,
  type AssistantPackRequestStatus,
  type DeliverySubscriptionEndReason,
  type MarketingConsentSource,
  type SubscriptionChangeStatus,
  type SubscriptionPauseActor,
  type SubscriptionSkipReason,
} from '@floral/domain';

export const YES = 'sí';
export const NO = 'no';

export const LABELS = {
  customerType: { PERSON: 'Persona', COMPANY: 'Empresa' } satisfies Record<CustomerType, string>,
  source: {
    MERCHANT_DIRECT: 'Cliente propio',
    NETWORK_B2B: 'Gardelia Network',
    MARKETPLACE_B2C: 'Marketplace',
    IMPORT: 'Importado',
    MANUAL: 'Manual',
  } satisfies Record<AcquisitionSource, string>,
  record: { ACTIVE: 'Activo', ARCHIVED: 'Archivado' } satisfies Record<RecordStatus, string>,
  itemType: {
    CUT_FLOWER: 'Flor de corte',
    FOLIAGE: 'Follaje',
    PLANT: 'Planta',
    BOUQUET: 'Ramo',
    CONTAINER: 'Florero o maceta',
    PACKAGING: 'Empaque',
    ACCESSORY: 'Accesorio',
    SERVICE: 'Servicio',
    SERVICE_ADDON: 'Complemento de servicio',
  } satisfies Record<CatalogItemType, string>,
  // Contenitori (ADR-098): la forma con cui il boceto li disegna.
  containerShape: {
    VASE: 'Florero',
    BOX: 'Caja',
    BASKET: 'Canasta',
    POT: 'Maceta',
  } satisfies Record<ContainerShape, string>,
  unit: { STEM: 'tallo', BUNCH: 'manojo', PIECE: 'pieza', SERVICE: 'servicio' } satisfies Record<
    SaleUnit,
    string
  >,
  availability: {
    AVAILABLE: 'Disponible',
    LIMITED: 'Limitado',
    OUT_OF_STOCK: 'Agotado',
    ON_REQUEST: 'Bajo pedido',
  } satisfies Record<Availability, string>,
  quoteStatus: {
    DRAFT: 'Borrador',
    SENT: 'Enviada',
    ACCEPTED: 'Aceptada',
    REJECTED: 'Rechazada',
    EXPIRED: 'Vencida',
    CANCELLED: 'Cancelada',
  } satisfies Record<QuoteStatus, string>,
  /** Report → «Preventivi» (ADR-103): com'è andato un preventivo, oggi. */
  quoteOutcome: {
    DRAFT: 'En borrador',
    WAITING: 'Esperando respuesta',
    ACCEPTED: 'Aceptada, sin pedido',
    ORDERED: 'Convertida en pedido, suscripción o visita',
    REJECTED: 'Rechazada',
    EXPIRED: 'Vencida',
    CANCELLED: 'Cancelada',
  } satisfies Record<QuoteOutcome, string>,
  quoteOrigin: {
    COUNTER: 'De la florería',
    REQUEST: 'Solicitud de la tienda en línea',
    CARE: 'Floral Care',
  } satisfies Record<QuoteOrigin, string>,
  /** «Cómo nos conoció» (come `customers.channels` dell'app), più Gardelia e «sin indicar». */
  customerChannel: {
    walk_in: 'En tienda',
    phone: 'Llamada',
    whatsapp: 'WhatsApp',
    instagram: 'Instagram',
    facebook: 'Facebook',
    website: 'Sitio web',
    referral: 'Recomendación',
    event: 'Evento',
    online_store: 'Tienda en línea',
    other: 'Otro',
    gardelia: 'Gardelia (marketplace)',
    unknown: 'Sin indicar',
  } satisfies Record<AcquisitionChannel | 'gardelia' | 'unknown', string>,
  lineKind: {
    CATALOG_ITEM: 'Catálogo',
    CUSTOM: 'Concepto libre',
    BUILDER: 'Diseñador',
  } satisfies Record<QuoteLineKind, string>,
  /** Nei Report i disegni del Diseñador contano insieme (come nella pagina «Margini»). */
  builderProducts: 'Diseños del Diseñador',
  orderStatus: {
    DRAFT: 'Borrador',
    PENDING_ACCEPTANCE: 'Por aceptar',
    CONFIRMED: 'Confirmado',
    IN_PREPARATION: 'En preparación',
    READY: 'Listo',
    OUT_FOR_DELIVERY: 'En camino',
    DELIVERED: 'Entregado',
    PICKED_UP: 'Recogido',
    CANCELLED: 'Cancelado',
  } satisfies Record<OrderStatus, string>,
  mode: { DELIVERY: 'Envío a domicilio', PICKUP: 'Recoge en tienda' } satisfies Record<
    FulfillmentMode,
    string
  >,
  paymentStatus: { UNPAID: 'Sin pagar', PARTIAL: 'Anticipo', PAID: 'Pagado' } satisfies Record<
    OrderPaymentStatus,
    string
  >,
  paymentKind: {
    DEPOSIT: 'Anticipo',
    BALANCE: 'Pago',
    REVERSAL: 'Anulación',
    REFUND: 'Reembolso',
  } satisfies Record<OrderPaymentKind, string>,
  method: {
    CASH: 'Efectivo',
    TRANSFER: 'Transferencia',
    CARD_TERMINAL: 'Terminal (tarjeta)',
    PAYMENT_LINK: 'Enlace de pago',
    OTHER: 'Otro',
  } satisfies Record<PaymentMethod, string>,
  inventoryKind: {
    OPENING: 'Existencia inicial',
    PURCHASE: 'Compra',
    USE: 'Uso',
    WASTE: 'Merma',
    ADJUSTMENT: 'Conteo',
    REVERSAL: 'Anulación',
  } satisfies Record<InventoryEntryKind, string>,
  role: { OWNER: 'Propietario', MANAGER: 'Gerente', STAFF: 'Equipo' } satisfies Record<
    MembershipRole,
    string
  >,
  memberStatus: { ACTIVE: 'Activo', SUSPENDED: 'Desactivado' } satisfies Record<
    MembershipStatus,
    string
  >,
  consentSource: {
    SHOP: 'La florería',
    ONLINE: 'El cliente en línea',
  } satisfies Record<MarketingConsentSource, string>,
  occasion: {
    BIRTHDAY: 'Cumpleaños',
    ANNIVERSARY: 'Aniversario',
    CUSTOM: 'Otra fecha',
  } satisfies Record<OccasionType, string>,
  contractKind: {
    CARE: 'Floral Care',
    DELIVERY: 'Entregas periódicas',
  } satisfies Record<CustomerSubscriptionKind, string>,
  /** M7-1: perché è finita una suscripción de entregas. */
  subscriptionEndReason: {
    TERM: 'Terminó su plazo',
    BUYER: 'La canceló el cliente',
    SHOP: 'La terminó la florería',
    ACCOUNT_DELETED: 'El cliente eliminó su cuenta',
  } satisfies Record<DeliverySubscriptionEndReason, string>,
  /** M7-1: quién saltó una entrega. */
  subscriptionSkipReason: {
    BUYER: 'El cliente',
    SHOP: 'La florería',
    CLOSED: 'Día cerrado',
  } satisfies Record<SubscriptionSkipReason, string>,
  /** M7-2: chi ha messo o tolto una pausa. */
  subscriptionActor: {
    BUYER: 'El cliente',
    SHOP: 'La florería',
  } satisfies Record<SubscriptionPauseActor, string>,
  /** M7-2: lo stato di un cambio (applicato al banco: senza la risposta del cliente). */
  subscriptionChangeStatus: {
    PENDING: 'Espera la respuesta del cliente',
    APPLIED: 'Aceptado por el cliente',
    APPLIED_AT_COUNTER: 'Aplicado (cliente avisado por la florería)',
    DECLINED: 'El cliente dijo que no',
    WITHDRAWN: 'Retirado',
  } satisfies Record<SubscriptionChangeStatus | 'APPLIED_AT_COUNTER', string>,
  contractStatus: {
    DRAFT: 'Borrador',
    ACTIVE: 'Activo',
    PAUSED: 'En pausa',
    ENDED: 'Terminado',
    CANCELLED: 'Cancelado',
  } satisfies Record<CustomerSubscriptionStatus, string>,
  frequency: {
    MONTHLY_1: 'Una vez al mes',
    MONTHLY_2: 'Dos veces al mes',
    WEEKLY: 'Cada semana',
    CUSTOM: 'Fechas elegidas',
  } satisfies Record<CareFrequency, string>,
  visitStatus: {
    SCHEDULED: 'Programada',
    IN_PROGRESS: 'En curso',
    DONE: 'Hecha',
    NOT_DONE: 'No se pudo',
    CANCELLED: 'Cancelada',
    TO_RESCHEDULE: 'Por reprogramar',
  } satisfies Record<CareVisitStatus, string>,
  plantSize: { SMALL: 'Chica', MEDIUM: 'Mediana', LARGE: 'Grande' } satisfies Record<
    PlantSize,
    string
  >,
  // Cargos e pagamenti di Floral Care (ADR-082), con le parole di "Cobros" e della pagina del cargo.
  chargeStatus: {
    PENDING: 'Pendiente',
    PARTIAL: 'Pago parcial',
    OVERDUE: 'Vencido',
    PAID: 'Pagado',
    NO_BALANCE: 'Sin saldo',
    IN_FAVOR: 'A favor del cliente',
    REFUNDED: 'Devuelto',
  } satisfies Record<CareChargeStatus, string>,
  chargeLineKind: {
    VISITS: 'Visitas del mes',
    VISIT_DEBIT: 'Visita que no estaba en un cargo',
    VISIT_CREDIT: 'Crédito por una visita',
    EXTRA_VISIT: 'Visita extra',
    ONE_TIME_SERVICE: 'Servicio de una sola vez',
    CREDIT_CARRIED_IN: 'Saldo a favor de un cargo anterior',
    CREDIT_CARRIED_OUT: 'Saldo a favor que pasa al próximo cargo',
    ADJUSTMENT: 'Ajuste',
    ASSISTANT: 'Asistente de plantas',
  } satisfies Record<CareChargeLineKind, string>,
  /** M6-3: i tipi di crediti dell'assistente nell'esportazione. */
  assistantCreditKind: {
    GIVE: 'Regalo de la florería',
    RETURN_ENDED: 'Devueltos al terminar el contrato',
    MONTHLY: 'Consultas del mes',
    PACK: 'Paquete pedido por el cliente',
  } satisfies Record<AssistantCreditKind, string>,
  assistantPackStatus: {
    PENDING: 'Por aprobar',
    APPROVED: 'Aprobado',
    DECLINED: 'No aprobado',
    CANCELLED: 'Cancelado',
  } satisfies Record<AssistantPackRequestStatus, string>,
  creditReason: {
    TO_RESCHEDULE: 'Por reprogramar',
    SHOP: 'La quitó la florería',
    SCHEDULE_CHANGE: 'Cambio de horario',
    CONTRACT_END: 'Fin del contrato',
    NOT_DONE: 'No pudimos ir',
    CUSTOMER: 'El cliente avisó a tiempo',
    PAUSE: 'Contrato en pausa',
  } satisfies Record<CareCreditReason, string>,
  careBlockAction: {
    MOVE: 'Se mueven a otro día',
    CANCEL: 'Se cancelan sin cobrar',
  } satisfies Record<CareBlockAction, string>,
  careBlockWholeDay: 'Todo el día',
  carePortalInviteStatus: {
    PENDING: 'Pendiente',
    ACCEPTED: 'Aceptada',
    REVOKED: 'Revocada',
    EXPIRED: 'Vencida',
  } satisfies Record<CarePortalInviteStatus, string>,
  carePortalRevokeReason: {
    MANUAL: 'Quitado por la florería',
    CUSTOMER_ARCHIVED: 'Cliente archivado',
    CONTRACT_ENDED: 'Contrato terminado',
  } satisfies Record<CarePortalRevokeReason, string>,
  carePortalAllContracts: 'Todos los contratos del cliente',
  careMessageAuthor: {
    CUSTOMER: 'Cliente',
    SHOP: 'Florería',
  } satisfies Record<CareMessageAuthor, string>,
  careMessageDeletedAuthor: 'Cuenta eliminada',
  /** Messaggi degli ordini online (M3). */
  orderMessageAuthor: { BUYER: 'Cliente', SHOP: 'Florería' },
  /** M3-2: domande «sì / no» e risposte nei messaggi, e lo stato dei cambi da confermare. */
  orderMessageKind: { MESSAGE: 'Mensaje', QUESTION: 'Pregunta (sí / no)', ANSWER: 'Respuesta' },
  orderQuestionAnswer: { YES: 'Sí', NO: 'No' },
  orderChangeStatus: {
    EDITING: 'En cambio',
    ASKED: 'Esperando al cliente',
    CONFIRMED: 'Confirmados',
    DECLINED: 'No aceptados',
  },
  /** M6-2a: il prezzo nuovo di un contratto di Floral Care. */
  carePriceChangeStatus: {
    PENDING: 'Esperando al cliente',
    ACCEPTED: 'Aceptado',
    DECLINED: 'No aceptado',
    WITHDRAWN: 'Retirado',
    APPLIED: 'Aplicado',
  },
  careMessagePhotoGone: 'quitada',
  /** M3-3: prove di pagamento e contanti di chi consegna. */
  moneyReviewStatus: { PENDING: 'En revisión', CONFIRMED: 'Confirmado', REJECTED: 'Rechazado' },
  proofPhotoDeleted: 'borrada',
  /** M8-2: le opinioni sugli ordini online. */
  reviewAnonymousAuthor: 'Cliente',
  orderReviewStatus: { VISIBLE: 'Visible', HIDDEN: 'Oculta por Gardelia' },
  orderReviewReportReason: {
    OFFENSIVE: 'Lenguaje ofensivo',
    PERSONAL_DATA: 'Datos personales',
    NOT_ABOUT_ORDER: 'No habla de este pedido',
    OTHER: 'Otro motivo',
  },
  /** M5: servizi in vetrina e richieste. */
  storefrontServiceKind: {
    ...STOREFRONT_SERVICE_PRESET_NAMES_ES,
    CUSTOM: 'Servicio de la florería',
  } satisfies Record<StorefrontServiceKind, string>,
  serviceRequestStatus: {
    NEW: 'Nueva',
    QUOTED: 'Con cotización',
    ACCEPTED: 'Aceptada',
    DECLINED: 'Rechazada',
    CANCELLED: 'Cancelada por el cliente',
    CLOSED: 'Cerrada',
  } satisfies Record<ServiceRequestStatus, string>,
  serviceDeclineReason: {
    NO_AVAILABILITY: 'Sin disponibilidad',
    OUT_OF_AREA: 'Fuera de zona',
    NOT_OFFERED: 'No lo hacemos',
    OTHER: 'Otro motivo',
  } satisfies Record<ServiceDeclineReason, string>,
  eventType: {
    WEDDING: 'Boda',
    XV: 'XV años',
    BAPTISM: 'Bautizo',
    CORPORATE: 'Corporativo',
    OTHER: 'Otro',
  } satisfies Record<EventType, string>,
  venueType: {
    RESTAURANT: 'Restaurante',
    HOTEL: 'Hotel',
    OFFICE: 'Oficina',
    SHOP: 'Tienda',
    OTHER: 'Otro',
  } satisfies Record<VenueType, string>,
  venueRecurrence: { ONCE: 'Una vez', RECURRING: 'Periódica' } satisfies Record<
    VenueRecurrence,
    string
  >,
  weeklyDuration: {
    ONE_MONTH: '1 mes',
    THREE_MONTHS: '3 meses',
    SIX_MONTHS: '6 meses',
    OPEN: 'Sin fecha de fin',
  } satisfies Record<WeeklyDuration, string>,
  weekday: ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'],
  carePaymentKind: {
    PAYMENT: 'Pago',
    REVERSAL: 'Anulación',
    REFUND: 'Devolución',
  } satisfies Record<CarePaymentKind, string>,
  carePaymentStatus: {
    RECORDED: 'Registrado',
    PENDING: 'Por registrar',
    REJECTED: 'Rechazado',
  } satisfies Record<CarePaymentStatus, string>,
} as const;

/** Il file che spiega lo ZIP, in testa all'archivio. */
export function readme(input: {
  readonly shopName: string;
  readonly exportedAt: string;
  readonly files: readonly {
    readonly name: string;
    readonly rows: number;
    readonly what: string;
  }[];
}): string {
  return [
    `Datos de ${input.shopName}`,
    `Descargados el ${input.exportedAt} desde Gardelia.`,
    '',
    'Cada archivo .csv se abre con Excel, Numbers o Google Sheets. Los importes están en pesos,',
    'con punto decimal; las fechas, en la zona horaria de tu florería. La columna "id" sirve para',
    'relacionar archivos (por ejemplo, el cliente de cada pedido).',
    '',
    'Archivos:',
    ...input.files.map((file) => `- ${file.name}: ${file.what} (${file.rows})`),
    '',
    'No incluye las fotos (catálogo, ramos, entregas, visitas), las imágenes del Diseñador ni el',
    'registro de actividad. Los datos siguen en Gardelia: descargarlos no borra nada.',
    '',
  ].join('\r\n');
}

/**
 * Le risposte del modulo di una richiesta in una riga («Tipo: Boda; Invitados: 120; …»), per
 * l'esportazione e per le note del preventivo nato dalla richiesta (M5-2). Null se non c'è niente.
 */
export function serviceRequestDetailsEs(value: unknown): string | null {
  const answers = parseServiceRequestAnswers(value);
  if (!answers) return null;
  const time = (minutes: number) => formatTimeOfDay(minutes);
  const parts = [
    answers.eventType ? `Tipo: ${LABELS.eventType[answers.eventType]}` : null,
    answers.guests ? `Invitados: ${answers.guests}` : null,
    answers.place ? `Lugar: ${answers.place}` : null,
    answers.venueType ? `Lugar: ${LABELS.venueType[answers.venueType]}` : null,
    answers.recurrence ? `Frecuencia: ${LABELS.venueRecurrence[answers.recurrence]}` : null,
    answers.weekday !== undefined ? `Día: ${LABELS.weekday[answers.weekday]}` : null,
    answers.windowStartMinutes !== undefined && answers.windowEndMinutes !== undefined
      ? `Horario: ${time(answers.windowStartMinutes)}-${time(answers.windowEndMinutes)}`
      : null,
    answers.duration ? `Duración: ${LABELS.weeklyDuration[answers.duration]}` : null,
    answers.plants ? `Plantas: ${answers.plants}` : null,
    answers.frequency ? `Visitas: ${LABELS.frequency[answers.frequency]}` : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join('; ') : null;
}

/** «7 de enero de 2027» da "AAAA-MM-GG" (una data del calendario, senza ora). */
function longDateEs(isoDate: string): string {
  return new Intl.DateTimeFormat('es-MX', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(`${isoDate}T00:00:00Z`));
}

/**
 * M7-1 «Flores cada semana»: il piano della settimana in una frase, nella lingua del mercato (email
 * ed esportazioni): «Cada jueves, de 10:00 a 14:00, desde el 7 de enero de 2027, por 3 meses (13
 * entregas), a domicilio».
 */
export function weeklyPlanSentenceEs(plan: {
  readonly weekday: number;
  /** "HH:MM", o null: a qualsiasi ora. */
  readonly windowStart: string | null;
  readonly windowEnd: string | null;
  /** "AAAA-MM-GG": la prima consegna. */
  readonly firstDelivery: string;
  readonly duration: WeeklyDuration;
  readonly deliveries: number | null;
  readonly fulfillmentMode: FulfillmentMode;
}): string {
  const day = LABELS.weekday[plan.weekday] ?? '';
  const parts = [
    `Cada ${day}`,
    plan.windowStart && plan.windowEnd
      ? `de ${plan.windowStart} a ${plan.windowEnd}`
      : 'a cualquier hora',
    `desde el ${longDateEs(plan.firstDelivery)}`,
    plan.duration === 'OPEN'
      ? 'sin fecha de fin'
      : `por ${LABELS.weeklyDuration[plan.duration]}${
          plan.deliveries !== null
            ? ` (${plan.deliveries} ${plan.deliveries === 1 ? 'entrega' : 'entregas'})`
            : ''
        }`,
    plan.fulfillmentMode === 'DELIVERY' ? 'a domicilio' : 'para recoger en la tienda',
  ];
  return parts.join(', ');
}
