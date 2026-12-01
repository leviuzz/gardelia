/**
 * Template delle email transazionali (es-MX). Testo semplice + HTML minimale con stili inline.
 * Tutti i valori dinamici vengono sottoposti a escape HTML.
 */
import { BRAND, type MembershipRole } from '@floral/domain';
import type { EmailMessage } from './mailer';

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function layout(
  title: string,
  paragraphs: readonly string[],
  /** null = un'email solo informativa, senza pulsante. */
  action: { label: string; url: string } | null,
  footer: string,
): string {
  const body = paragraphs
    .map((p) => `<p style="margin:0 0 16px;line-height:1.6;color:#2f3b33">${p}</p>`)
    .join('');
  // Il margine sta nella cella (non nella tabella): sui telefoni la scheda non esce dallo schermo.
  return `<!doctype html><html lang="es-MX"><body style="margin:0;padding:16px 12px;background:#f6f4ef;font-family:Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px">
<tr><td style="padding:28px 24px">
<p style="margin:0 0 24px;font-size:14px;letter-spacing:.08em;text-transform:uppercase;color:#3f6b4f">${escapeHtml(BRAND.productName)}</p>
<h1 style="margin:0 0 16px;font-size:22px;color:#1f2a22">${escapeHtml(title)}</h1>
${body}
${action ? actionBlock(action) : ''}<p style="margin:0;font-size:12px;color:#8a918b">${escapeHtml(footer)}</p>
</td></tr></table></body></html>`;
}

function actionBlock(action: { label: string; url: string }): string {
  return `<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;background:#3f6b4f;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600">${escapeHtml(action.label)}</a></p>
<p style="margin:0 0 8px;font-size:13px;color:#6b746d">Si el botón no funciona, copia este enlace en tu navegador:</p>
<p style="margin:0 0 24px;font-size:13px;word-break:break-all"><a href="${escapeHtml(action.url)}" style="color:#3f6b4f">${escapeHtml(action.url)}</a></p>
`;
}

export function verificationEmail(input: { to: string; name: string; url: string }): EmailMessage {
  const subject = `Confirma tu correo en ${BRAND.productName}`;
  return {
    to: input.to,
    category: 'email_verification',
    subject,
    text: [
      `Hola ${input.name}:`,
      '',
      `Gracias por crear tu cuenta en ${BRAND.productName}. Confirma tu correo con este enlace:`,
      input.url,
      '',
      'El enlace vence en 1 hora. Si no creaste esta cuenta, ignora este mensaje.',
    ].join('\n'),
    html: layout(
      'Confirma tu correo',
      [
        `Hola ${escapeHtml(input.name)}:`,
        `Gracias por crear tu cuenta en ${escapeHtml(BRAND.productName)}. Confirma tu correo para empezar.`,
      ],
      { label: 'Confirmar correo', url: input.url },
      'El enlace vence en 1 hora. Si no creaste esta cuenta, ignora este mensaje.',
    ),
  };
}

export function passwordResetEmail(input: { to: string; name: string; url: string }): EmailMessage {
  return {
    to: input.to,
    category: 'password_reset',
    subject: `Restablece tu contraseña de ${BRAND.productName}`,
    text: [
      `Hola ${input.name}:`,
      '',
      'Recibimos una solicitud para restablecer tu contraseña. Usa este enlace:',
      input.url,
      '',
      'El enlace vence en 1 hora. Si no fuiste tú, ignora este mensaje: tu contraseña no cambiará.',
    ].join('\n'),
    html: layout(
      'Restablece tu contraseña',
      [
        `Hola ${escapeHtml(input.name)}:`,
        'Recibimos una solicitud para restablecer tu contraseña.',
      ],
      { label: 'Elegir nueva contraseña', url: input.url },
      'El enlace vence en 1 hora. Si no fuiste tú, ignora este mensaje: tu contraseña no cambiará.',
    ),
  };
}

const ROLE_LABELS_ES: Record<MembershipRole, string> = {
  OWNER: 'Propietario/a',
  MANAGER: 'Gerente',
  STAFF: 'Equipo',
};

export function invitationEmail(input: {
  to: string;
  inviterName: string;
  tenantName: string;
  role: MembershipRole;
  url: string;
  expiresInDays: number;
}): EmailMessage {
  const role = ROLE_LABELS_ES[input.role];
  return {
    to: input.to,
    category: 'invitation',
    subject: `${input.inviterName} te invitó a ${input.tenantName} en ${BRAND.productName}`,
    text: [
      'Hola:',
      '',
      `${input.inviterName} te invitó a unirte a ${input.tenantName} en ${BRAND.productName} con el rol "${role}".`,
      'Acepta la invitación con este enlace:',
      input.url,
      '',
      `La invitación vence en ${input.expiresInDays} días y solo puede aceptarse con esta dirección de correo.`,
    ].join('\n'),
    html: layout(
      `Te invitaron a ${input.tenantName}`,
      [
        `${escapeHtml(input.inviterName)} te invitó a unirte a <strong>${escapeHtml(input.tenantName)}</strong> en ${escapeHtml(BRAND.productName)} con el rol <strong>${escapeHtml(role)}</strong>.`,
      ],
      { label: 'Aceptar invitación', url: input.url },
      `La invitación vence en ${input.expiresInDays} días y solo puede aceptarse con esta dirección de correo.`,
    ),
  };
}

/**
 * Ai titolari della fioreria quando qualcuno ne programma l'eliminazione (ADR-074): data della
 * cancellazione definitiva e come recuperarla. Se non è stato lui, se ne accorge subito.
 */
export function tenantDeletionScheduledEmail(input: {
  to: string;
  name: string;
  tenantName: string;
  /** Data già scritta per chi legge, es. "24 de diciembre de 2026". */
  deleteOn: string;
  url: string;
}): EmailMessage {
  const footer =
    'Si no fuiste tú, recupera la florería con el botón y cambia tu contraseña. Para cualquier duda escríbenos a soporte@gardelia.co.';
  return {
    to: input.to,
    category: 'tenant_deletion_scheduled',
    subject: `${input.tenantName} se eliminará el ${input.deleteOn}`,
    text: [
      `Hola ${input.name}:`,
      '',
      `Se programó la eliminación de ${input.tenantName} en ${BRAND.productName}. Ya nadie la ve: ni tu equipo, ni tus clientes, ni tu tienda en línea.`,
      `El ${input.deleteOn} se borrará definitivamente con todos sus datos: clientes, pedidos, catálogo, inventario y fotos.`,
      '',
      'Hasta ese día puedes recuperarla desde aquí:',
      input.url,
      '',
      footer,
    ].join('\n'),
    html: layout(
      `${input.tenantName} se eliminará el ${input.deleteOn}`,
      [
        `Hola ${escapeHtml(input.name)}:`,
        `Se programó la eliminación de <strong>${escapeHtml(input.tenantName)}</strong> en ${escapeHtml(BRAND.productName)}. Ya nadie la ve: ni tu equipo, ni tus clientes, ni tu tienda en línea.`,
        `El <strong>${escapeHtml(input.deleteOn)}</strong> se borrará definitivamente con todos sus datos: clientes, pedidos, catálogo, inventario y fotos. Hasta ese día puedes recuperarla.`,
      ],
      { label: 'Recuperar la florería', url: input.url },
      footer,
    ),
  };
}

const PLATFORM_SUPPORT_LINE = 'Para cualquier duda escríbenos a soporte@gardelia.co.';

/**
 * Ai titolari quando la piattaforma sospende la fioreria (ADR-099): cosa vuol dire e come scrivere a
 * Gardelia. Mai il motivo (resta nel registro della piattaforma).
 */
export function tenantSuspendedEmail(input: {
  to: string;
  name: string;
  tenantName: string;
  /** «Escríbenos» (il WhatsApp della piattaforma); null se non configurato. */
  contactUrl: string | null;
}): EmailMessage {
  const title = `${input.tenantName} está suspendida en ${BRAND.productName}`;
  const paragraphs = [
    `Suspendimos ${input.tenantName} en ${BRAND.productName}. Mientras dure la suspensión, tu equipo no puede entrar y tus clientes no ven tu tienda en línea ni las páginas de sus pedidos.`,
    'Tus datos siguen guardados: no se borra nada.',
    ...(input.contactUrl ? ['Si quieres saber más o crees que es un error, escríbenos.'] : []),
  ];
  const action = input.contactUrl ? { label: 'Escríbenos', url: input.contactUrl } : null;
  return {
    to: input.to,
    category: 'tenant_suspended',
    subject: title,
    text: [
      `Hola ${input.name}:`,
      '',
      ...paragraphs.flatMap((p) => [p, '']),
      ...(action ? [`${action.label}: ${action.url}`, ''] : []),
      PLATFORM_SUPPORT_LINE,
    ].join('\n'),
    html: layout(
      title,
      [`Hola ${escapeHtml(input.name)}:`, ...paragraphs.map(escapeHtml)],
      action,
      PLATFORM_SUPPORT_LINE,
    ),
  };
}

/** Ai titolari quando la piattaforma riattiva la fioreria (ADR-099): tutto torna com'era. */
export function tenantReactivatedEmail(input: {
  to: string;
  name: string;
  tenantName: string;
  /** Dove si entra (la scelta della fioreria, `/app`). */
  url: string;
}): EmailMessage {
  const title = `${input.tenantName} está activa de nuevo`;
  const paragraphs = [
    `Reactivamos ${input.tenantName} en ${BRAND.productName}: tu equipo ya puede entrar y tus clientes vuelven a ver tu tienda en línea como antes.`,
  ];
  const action = { label: `Entrar a ${BRAND.productName}`, url: input.url };
  return {
    to: input.to,
    category: 'tenant_reactivated',
    subject: title,
    text: [
      `Hola ${input.name}:`,
      '',
      ...paragraphs.flatMap((p) => [p, '']),
      `${action.label}: ${action.url}`,
      '',
      PLATFORM_SUPPORT_LINE,
    ].join('\n'),
    html: layout(
      title,
      [`Hola ${escapeHtml(input.name)}:`, ...paragraphs.map(escapeHtml)],
      action,
      PLATFORM_SUPPORT_LINE,
    ),
  };
}

/** Conferma della cancellazione del conto cliente (ADR-068): niente si cancella senza il clic. */
export function deleteAccountEmail(input: { to: string; name: string; url: string }): EmailMessage {
  const footer =
    'El enlace vence en 24 horas. Si no pediste eliminar tu cuenta, ignora este mensaje: tu cuenta sigue igual.';
  return {
    to: input.to,
    category: 'account_deletion',
    subject: `Confirma que quieres eliminar tu cuenta de ${BRAND.productName}`,
    text: [
      `Hola ${input.name}:`,
      '',
      `Recibimos tu solicitud para eliminar tu cuenta de ${BRAND.productName}. Para confirmarla, abre este enlace:`,
      input.url,
      '',
      'Se borrarán tu nombre, tu correo, tu teléfono y tus direcciones guardadas. Los pedidos que hiciste siguen en las florerías que los atendieron.',
      '',
      footer,
    ].join('\n'),
    html: layout(
      'Confirma que quieres eliminar tu cuenta',
      [
        `Hola ${escapeHtml(input.name)}:`,
        `Recibimos tu solicitud para eliminar tu cuenta de ${escapeHtml(BRAND.productName)}.`,
        'Se borrarán tu nombre, tu correo, tu teléfono y tus direcciones guardadas. Los pedidos que hiciste siguen en las florerías que los atendieron.',
      ],
      { label: 'Eliminar mi cuenta', url: input.url },
      footer,
    ),
  };
}

// -----------------------------------------------------------------------------
// Ordini dalla tienda en línea (ADR-067). Nella lingua del mercato della fioreria (es-MX).
// -----------------------------------------------------------------------------

/** Dati comuni delle email di un ordine online, già formattati per chi legge. */
export interface OnlineOrderEmailFacts {
  readonly shopName: string;
  readonly numberLabel: string;
  readonly mode: 'DELIVERY' | 'PICKUP';
  /** Es. "martes 25 de noviembre, de 9:00 a 12:00". */
  readonly when: string;
  readonly totalLabel: string;
}

function modeLine(facts: OnlineOrderEmailFacts): string {
  return facts.mode === 'DELIVERY'
    ? `entrega a domicilio el ${facts.when}`
    : `recoger en la tienda el ${facts.when}`;
}

/** Testo semplice e HTML con lo stesso contenuto (i paragrafi sono testo, senza markup). */
function plainAndHtml(
  greeting: string,
  paragraphs: readonly string[],
  action: { label: string; url: string },
  footer: string,
  title: string,
): { text: string; html: string } {
  return {
    text: [
      greeting,
      '',
      ...paragraphs.flatMap((p) => [p, '']),
      `${action.label}: ${action.url}`,
      '',
      footer,
    ].join('\n'),
    html: layout(
      title,
      [escapeHtml(greeting), ...paragraphs.map((p) => escapeHtml(p).replaceAll('\n', '<br>'))],
      action,
      footer,
    ),
  };
}

/** A chi compra, appena manda l'ordine: lo riceve la fioreria, ancora da confermare. */
export function onlineOrderReceivedEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  acceptDays: number;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} recibió tu pedido ${facts.numberLabel}: ${modeLine(facts)}. Total: ${facts.totalLabel}.`,
      'La florería lo revisa y te escribimos en cuanto lo acepte, con las instrucciones para pagar. Todavía no pagues nada.',
      `Si la florería no responde en ${input.acceptDays === 1 ? '1 día' : `${input.acceptDays} días`}, cancelamos el pedido y te avisamos.`,
    ],
    { label: 'Ver mi pedido', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    'Recibimos tu pedido',
  );
  return {
    to: input.to,
    category: 'online_order_received',
    subject: `Recibimos tu pedido ${facts.numberLabel} para ${facts.shopName}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** A propietari e gerenti della fioreria: un ordine online da accettare o rifiutare. */
export function newOnlineOrderEmail(input: {
  to: string;
  buyerName: string;
  facts: OnlineOrderEmailFacts;
  /** Le righe già scritte, es. "2 × Ramo Clásico 12 rosas". */
  lines: readonly string[];
  /** Colonia e città della consegna (mai l'indirizzo intero), o null per il ritiro. */
  zone: string | null;
  recipientName: string | null;
  buyerNotes: string | null;
  /** Fino a quando si può accettare, già scritto (es. "jueves 28 de noviembre, 20:15"). */
  deadlineLabel: string;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const details = [
    `${input.buyerName} hizo el pedido ${facts.numberLabel} desde tu tienda en línea: ${modeLine(facts)}.`,
    input.lines.map((line) => `• ${line}`).join('\n'),
    ...(input.zone ? [`Entrega en ${input.zone}.`] : []),
    ...(input.recipientName ? [`Recibe: ${input.recipientName}.`] : []),
    ...(input.buyerNotes ? [`Comentarios del cliente: «${input.buyerNotes}»`] : []),
    `Total: ${facts.totalLabel}.`,
    `Acéptalo o recházalo antes del ${input.deadlineLabel}: si nadie responde, se cancela solo y le avisamos al cliente.`,
  ];
  const body = plainAndHtml(
    'Hola:',
    details,
    { label: 'Ver y aceptar', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    'Nuevo pedido en línea',
  );
  return {
    to: input.to,
    category: 'online_order_new',
    subject: `Nuevo pedido en línea ${facts.numberLabel}`,
    ...body,
  };
}

/** A chi compra: la fioreria ha accettato, ecco come pagare (pagamento diretto, D-26). */
export function onlineOrderAcceptedEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  /** Forme di pagamento già tradotte (es. "Transferencia, Efectivo"). */
  paymentMethods: readonly string[];
  paymentInstructions: string | null;
  url: string;
  replyTo: string | null;
  /** «¿Tienes plantas?» (M2-2): Floral Care della fioreria con il suo «desde», o null. */
  careUpsell?: { readonly priceLabel: string; readonly url: string } | null;
}): EmailMessage {
  const { facts } = input;
  const payment =
    input.paymentMethods.length > 0
      ? `Cómo pagar: ${input.paymentMethods.join(', ')}.`
      : 'La florería te contactará para acordar el pago.';
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} aceptó tu pedido ${facts.numberLabel}: ${modeLine(facts)}. Total: ${facts.totalLabel}.`,
      payment,
      ...(input.paymentInstructions ? [input.paymentInstructions] : []),
      `Le pagas directamente a la florería: ${BRAND.productName} no recibe tu dinero.`,
      ...(input.careUpsell
        ? [
            `¿Tienes plantas? ${facts.shopName} te las cuida con Floral Care desde ${input.careUpsell.priceLabel} por visita: ${input.careUpsell.url}`,
          ]
        : []),
    ],
    { label: 'Ver mi pedido', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    'Tu pedido fue aceptado',
  );
  return {
    to: input.to,
    category: 'online_order_accepted',
    subject: `${facts.shopName} aceptó tu pedido ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * A chi compra, quando l'ordine non si fa: rifiutato dalla fioreria, annullato dopo averlo
 * accettato, o scaduto senza risposta.
 */
export function onlineOrderCancelledEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  /** `unconfirmed` (M3-2): chi compra non ha confermato in tempo i cambi chiesti dalla fioreria. */
  kind: 'rejected' | 'cancelled' | 'expired' | 'withdrawn' | 'unconfirmed';
  reason: string | null;
  url: string;
  searchUrl: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const reason = input.reason ? [`Motivo: ${input.reason}`] : [];
  const paragraphs =
    input.kind === 'rejected'
      ? [
          `${facts.shopName} no puede atender tu pedido ${facts.numberLabel} (${modeLine(facts)}).`,
          ...reason,
          'No tienes que pagar nada. Puedes buscar otra florería que entregue en tu zona.',
        ]
      : input.kind === 'expired'
        ? [
            `${facts.shopName} no confirmó a tiempo tu pedido ${facts.numberLabel} (${modeLine(facts)}), así que lo cancelamos.`,
            'No tienes que pagar nada. Puedes buscar otra florería que entregue en tu zona.',
          ]
        : input.kind === 'unconfirmed'
          ? [
              `No confirmaste a tiempo los cambios que ${facts.shopName} propuso para tu pedido ${facts.numberLabel} (${modeLine(facts)}), así que lo cancelamos.`,
              'No tienes que pagar nada. Puedes buscar otra florería que entregue en tu zona.',
            ]
          : input.kind === 'withdrawn'
            ? [
                `Cancelaste tu pedido ${facts.numberLabel} en ${facts.shopName} (${modeLine(facts)}).`,
                'No tienes que pagar nada. Ya le avisamos a la florería.',
              ]
            : [
                `${facts.shopName} canceló tu pedido ${facts.numberLabel} (${modeLine(facts)}).`,
                ...reason,
                'Si ya pagaste, ponte en contacto con la florería para la devolución.',
              ];
  const action =
    input.kind === 'cancelled' || input.kind === 'withdrawn'
      ? { label: 'Ver mi pedido', url: input.url }
      : { label: 'Buscar otra florería', url: input.searchUrl };
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    paragraphs,
    action,
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    'Tu pedido no se realizará',
  );
  return {
    to: input.to,
    category: 'online_order_cancelled',
    subject:
      input.kind === 'rejected'
        ? `${facts.shopName} no puede atender tu pedido ${facts.numberLabel}`
        : input.kind === 'withdrawn'
          ? `Cancelaste tu pedido ${facts.numberLabel}`
          : `Tu pedido ${facts.numberLabel} fue cancelado`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * Al cliente di un ordine del banco (ADR-072), quando la fioreria lo conferma e ha spuntato
 * "Enviar la confirmación": riepilogo e link per seguire l'ordine. Il pagamento si accorda con la
 * fioreria (alla conferma non c'è ancora nessun pagamento registrato), quindi qui c'è solo il totale.
 */
export function counterOrderConfirmedEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} confirmó tu pedido ${facts.numberLabel}: ${modeLine(facts)}. Total: ${facts.totalLabel}.`,
      'Con el enlace puedes ver tu pedido y en qué paso va.',
      input.replyTo
        ? 'Si algo no está bien, responde a este correo y le llega a la florería.'
        : 'Si algo no está bien, ponte en contacto con la florería.',
    ],
    { label: 'Ver mi pedido', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${facts.shopName}.`,
    'Tu pedido está confirmado',
  );
  return {
    to: input.to,
    category: 'counter_order_confirmed',
    subject: `${facts.shopName} confirmó tu pedido ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** Una riga del preventivo nell'email: «2 × Ramo Clásico: $1,180.00». */
export interface QuoteEmailLine {
  readonly description: string;
  readonly quantity: number;
  readonly totalLabel: string;
}

/**
 * Al cliente del banco (ADR-096): la fioreria gli manda il preventivo per email, con il link per
 * vederlo e accettarlo (lo stesso di «Condividi il link»). Le righe, lo sconto, il totale e fino a
 * quando vale; per un preventivo che si ripete ogni settimana, il piano e il prezzo di ogni consegna.
 */
export function quoteSentEmail(input: {
  to: string;
  name: string;
  shopName: string;
  numberLabel: string;
  lines: readonly QuoteEmailLine[];
  /** Righe non mostrate (oltre il tetto dell'email): «y 3 conceptos más». */
  moreLines: number;
  subtotalLabel: string;
  discountLabel: string | null;
  totalLabel: string;
  validUntilLabel: string | null;
  notes: string | null;
  /**
   * «Cada jueves, de 10:00 a 14:00, desde el 7 de enero de 2027, …», il costo di consegna di ogni
   * volta (null se è 0) e il prezzo a consegna.
   */
  weekly: {
    readonly planSentence: string;
    readonly deliveryFeeLabel: string | null;
    readonly perDeliveryLabel: string;
  } | null;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const lines = [
    ...input.lines.map((line) => `${line.quantity} × ${line.description}: ${line.totalLabel}`),
    ...(input.moreLines > 0
      ? [`y ${input.moreLines} ${input.moreLines === 1 ? 'concepto más' : 'conceptos más'}`]
      : []),
  ].join('\n');
  // Come la pagina del link: con uno sconto o la consegna, prima il subtotale, così i conti tornano.
  const adjustments = [
    ...(input.discountLabel ? [`Descuento: −${input.discountLabel}`] : []),
    ...(input.weekly?.deliveryFeeLabel ? [`Envío: ${input.weekly.deliveryFeeLabel}`] : []),
  ];
  const totals = [
    ...(adjustments.length > 0 ? [`Subtotal: ${input.subtotalLabel}`] : []),
    ...adjustments,
    input.weekly ? `Por entrega: ${input.weekly.perDeliveryLabel}` : `Total: ${input.totalLabel}`,
  ].join('\n');
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${input.shopName} te envía la cotización ${input.numberLabel}.`,
      lines,
      totals,
      ...(input.weekly
        ? [
            `Es una suscripción semanal: ${input.weekly.planSentence}.`,
            `Pagas cada entrega directo a ${input.shopName}; no se cobra nada por adelantado.`,
          ]
        : []),
      ...(input.validUntilLabel ? [`Válida hasta el ${input.validUntilLabel}.`] : []),
      ...(input.notes ? [`Notas de ${input.shopName}: ${input.notes}`] : []),
      'Con el botón la ves completa y, si te parece bien, la aceptas en línea.',
      input.replyTo
        ? 'Si tienes dudas, responde a este correo y le llega a la florería.'
        : 'Si tienes dudas, ponte en contacto con la florería.',
    ],
    { label: 'Ver y aceptar la cotización', url: input.url },
    `Recibiste este correo porque ${input.shopName} te preparó una cotización.`,
    'Tu cotización',
  );
  return {
    to: input.to,
    category: 'quote_sent',
    subject: `${input.shopName} te envía la cotización ${input.numberLabel}`,
    fromName: input.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * A proprietari e gerenti (ADR-096): il cliente ha accettato dal link un preventivo del banco. Il
 * nome del cliente solo nel testo, non nell'oggetto; il pulsante porta al preventivo, da dove si crea
 * l'ordine (o l'abbonamento, se si ripete ogni settimana).
 */
export function quoteAcceptedShopEmail(input: {
  to: string;
  shopName: string;
  customerName: string;
  numberLabel: string;
  totalLabel: string;
  weekly: boolean;
  url: string;
}): EmailMessage {
  const body = plainAndHtml(
    'Hola:',
    [
      `${input.customerName} aceptó la cotización ${input.numberLabel} desde el enlace. ${
        input.weekly ? 'Por entrega' : 'Total'
      }: ${input.totalLabel}.`,
      input.weekly
        ? 'Ahora crea la suscripción desde la cotización.'
        : 'Ahora crea el pedido desde la cotización.',
    ],
    { label: 'Ver la cotización', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${input.shopName}.`,
    'Cotización aceptada',
  );
  return {
    to: input.to,
    category: 'quote_accepted_shop',
    subject: `Aceptaron la cotización ${input.numberLabel}`,
    ...body,
  };
}

/** A propietari e gerenti: chi compra ha annullato un ordine online prima che lo accettassero. */
export function onlineOrderWithdrawnEmail(input: {
  to: string;
  buyerName: string;
  facts: OnlineOrderEmailFacts;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    'Hola:',
    [
      `${input.buyerName} canceló el pedido ${facts.numberLabel} (${modeLine(facts)}) antes de que lo aceptaras.`,
      'No tienes que hacer nada: el pedido queda cancelado.',
    ],
    { label: 'Ver el pedido', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    'Pedido cancelado por el cliente',
  );
  return {
    to: input.to,
    category: 'online_order_withdrawn',
    subject: `${input.buyerName} canceló el pedido ${facts.numberLabel}`,
    ...body,
  };
}

// -----------------------------------------------------------------------------
// Marketplace M3 (ADR-088): avvisi dei passi e dei cambi a chi compra, messaggi, promemoria
// -----------------------------------------------------------------------------

/** I passi dell'ordine che avvisano chi compra (`orderStepNotice` nel dominio). */
export type OnlineOrderStep = 'preparing' | 'ready_pickup' | 'on_the_way' | 'delivered';

const STEP_TEXTS: Readonly<
  Record<
    OnlineOrderStep,
    { title: string; subject: (n: string) => string; body: (shop: string, n: string) => string }
  >
> = {
  preparing: {
    title: 'Estamos preparando tu pedido',
    subject: (n) => `Estamos preparando tu pedido ${n}`,
    body: (shop, n) => `${shop} ya está preparando tu pedido ${n}.`,
  },
  ready_pickup: {
    title: 'Tu pedido está listo para recoger',
    subject: (n) => `Tu pedido ${n} está listo para recoger`,
    body: (shop, n) => `Tu pedido ${n} de ${shop} ya está listo para recoger.`,
  },
  on_the_way: {
    title: 'Tu pedido va en camino',
    subject: (n) => `Tu pedido ${n} va en camino`,
    body: (shop, n) => `${shop} salió a entregar tu pedido ${n}.`,
  },
  delivered: {
    title: 'Entregamos tu pedido',
    subject: (n) => `Entregamos tu pedido ${n}`,
    body: (shop, n) => `${shop} entregó tu pedido ${n}.`,
  },
};

/** A chi compra, a un passo dell'ordine: in preparazione, pronto per il ritiro, in consegna, consegnato. */
export function onlineOrderStepEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  step: OnlineOrderStep;
  /** Per il ritiro: dove e quando (già scritti). */
  pickupAddress: string | null;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const texts = STEP_TEXTS[input.step];
  const paragraphs = [
    texts.body(facts.shopName, facts.numberLabel),
    ...(input.step === 'ready_pickup'
      ? [
          `Puedes recogerlo el ${facts.when}.`,
          ...(input.pickupAddress ? [`Dirección: ${input.pickupAddress}`] : []),
        ]
      : []),
    ...(input.step === 'delivered'
      ? [
          'En tu pedido puedes ver la foto de la entrega y quién lo recibió, cuando la florería los registre.',
        ]
      : []),
  ];
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    paragraphs,
    { label: 'Ver mi pedido', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    texts.title,
  );
  return {
    to: input.to,
    category: 'online_order_step',
    subject: texts.subject(facts.numberLabel),
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** A chi compra, quando la fioreria cambia l'ordine e lo avvisa: com'è adesso. */
export function onlineOrderChangedEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  lines: readonly string[];
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} actualizó tu pedido ${facts.numberLabel}. Así queda: ${modeLine(facts)}.`,
      input.lines.map((line) => `• ${line}`).join('\n'),
      `Total: ${facts.totalLabel}.`,
      'Si algo no está bien, escríbele a la florería desde tu pedido.',
    ],
    { label: 'Ver mi pedido', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    'Tu pedido cambió',
  );
  return {
    to: input.to,
    category: 'online_order_changed',
    subject: `Cambió tu pedido ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * A chi compra (M3-3): la fioreria ha registrato un pagamento (a mano, da una prova o dai contanti)
 * o un rimborso. Con totale, pagato e quanto manca. Non è un comprobante fiscal: lo dice.
 */
export function orderPaymentRecordedEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  refund: boolean;
  amountLabel: string;
  paidLabel: string;
  balanceLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      ...(input.refund
        ? [
            `${facts.shopName} registró un reembolso de ${input.amountLabel} de tu pedido ${facts.numberLabel}.`,
            `Lo pagado queda en ${input.paidLabel}. Si no ves el dinero en unos días, escríbele a la florería desde tu pedido.`,
          ]
        : [
            `${facts.shopName} registró tu pago de ${input.amountLabel} del pedido ${facts.numberLabel}.`,
            `Total: ${facts.totalLabel}. Pagado: ${input.paidLabel}. Por pagar: ${input.balanceLabel}.`,
          ]),
      'Este correo no es un comprobante fiscal: si necesitas factura, pídela a la florería.',
    ],
    { label: 'Ver mi pedido', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    input.refund ? 'Reembolso registrado' : 'Pago registrado',
  );
  return {
    to: input.to,
    category: input.refund ? 'online_order_refund' : 'online_order_payment',
    subject: input.refund
      ? `Te reembolsamos ${input.amountLabel} del pedido ${facts.numberLabel}`
      : `Registramos tu pago de ${input.amountLabel} del pedido ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** A chi compra (M3-3): la fioreria non ha trovato il pagamento della sua prova, con il motivo. */
export function paymentProofRejectedEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  amountLabel: string;
  reason: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} revisó tu comprobante de ${input.amountLabel} del pedido ${facts.numberLabel} y no encontró el pago.`,
      `Motivo: ${input.reason}`,
      'Revisa el pago o escríbele a la florería desde tu pedido.',
    ],
    { label: 'Ver mi pedido', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    'No encontramos tu pago',
  );
  return {
    to: input.to,
    category: 'online_order_proof_rejected',
    subject: `No encontramos tu pago del pedido ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** A proprietari e gerenti (M3-3): chi compra ha caricato una prova di pagamento da controllare. */
export function paymentProofReceivedShopEmail(input: {
  to: string;
  shopName: string;
  numberLabel: string;
  amountLabel: string;
  url: string;
}): EmailMessage {
  const body = plainAndHtml(
    'Hola:',
    [
      `El cliente del pedido ${input.numberLabel} subió un comprobante de pago de ${input.amountLabel}.`,
      'Revísalo: si encuentras el pago, confírmalo y queda registrado; si no, dile por qué.',
    ],
    { label: 'Revisar el comprobante', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${input.shopName}.`,
    'Comprobante de pago',
  );
  return {
    to: input.to,
    category: 'online_order_proof_received',
    subject: `Comprobante de pago del pedido ${input.numberLabel}`,
    ...body,
  };
}

/**
 * A propietari e gerenti (M8-2): chi ha fatto l'ordine ha lasciato un'opinione. Le stelle e il nome
 * pubblico, mai il testo (si legge nell'ordine, come i messaggi).
 */
export function newOrderReviewShopEmail(input: {
  to: string;
  shopName: string;
  numberLabel: string;
  authorLabel: string;
  rating: number;
  url: string;
}): EmailMessage {
  const stars = input.rating === 1 ? '1 estrella' : `${input.rating} estrellas`;
  const body = plainAndHtml(
    'Hola:',
    [
      `${input.authorLabel} dejó una opinión de ${stars} sobre el pedido ${input.numberLabel}.`,
      'Se ve en tu tienda en línea. Puedes responderle desde el pedido: tu respuesta también se ve en la tienda.',
    ],
    { label: 'Ver la opinión', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${input.shopName}.`,
    'Nueva opinión',
  );
  return {
    to: input.to,
    category: 'online_order_review_new',
    subject: `Nueva opinión sobre el pedido ${input.numberLabel}: ${stars}`,
    ...body,
  };
}

/**
 * A chi ha fatto l'ordine, il giorno dopo la consegna o il ritiro (M8-2): «¿Cómo te fue?», con
 * «Dar mi opinión» e «Pedir de nuevo» (la pagina dell'ordine) e, se la fioreria offre Floral Care in
 * vetrina, l'invito (C9). Una volta per ordine.
 */
export function orderReviewAskEmail(input: {
  to: string;
  name: string;
  shopName: string;
  numberLabel: string;
  url: string;
  replyTo: string | null;
  careUpsell?: { readonly priceLabel: string; readonly url: string } | null;
}): EmailMessage {
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `¿Cómo te fue con tu pedido ${input.numberLabel} de ${input.shopName}? Cuéntanos qué te pareció: tu opinión ayuda a la florería y a otras personas que buscan flores.`,
      'Desde tu pedido también puedes pedirlo de nuevo con los mismos datos de entrega.',
      ...(input.careUpsell
        ? [
            `¿Tienes plantas? ${input.shopName} te las cuida con Floral Care desde ${input.careUpsell.priceLabel} por visita: ${input.careUpsell.url}`,
          ]
        : []),
    ],
    { label: 'Dar mi opinión', url: input.url },
    `Te escribimos una sola vez por este pedido, que hiciste en ${BRAND.productName}.`,
    '¿Cómo te fue?',
  );
  return {
    to: input.to,
    category: 'online_order_review_ask',
    subject: `¿Cómo te fue con tu pedido ${input.numberLabel}?`,
    fromName: input.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** A chi consegna (M3-3): gli hanno assegnato la consegna di un ordine (zona, mai l'indirizzo). */
export function orderAssignedEmail(input: {
  to: string;
  name: string;
  shopName: string;
  numberLabel: string;
  when: string;
  zone: string | null;
  url: string;
}): EmailMessage {
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `En ${input.shopName} te asignaron la entrega del pedido ${input.numberLabel}: ${input.when}.`,
      ...(input.zone ? [`Zona: ${input.zone}.`] : []),
      'Los datos de la entrega y de quien recibe están en el pedido y en tu ruta del día.',
    ],
    { label: 'Ver el pedido', url: input.url },
    `Recibes este correo porque formas parte del equipo de ${input.shopName}.`,
    'Te asignaron una entrega',
  );
  return {
    to: input.to,
    category: 'order_assigned',
    subject: `Te asignaron la entrega del pedido ${input.numberLabel} para el ${input.when}`,
    ...body,
  };
}

/**
 * A chi compra (M3-2): la fioreria propone dei cambi a un ordine ancora da accettare. La lista dei
 * cambi e la scadenza; mai il messaggio della fioreria (si legge nella pagina dell'ordine).
 */
export function orderChangeAskedEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  changes: readonly string[];
  deadlineLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} propone estos cambios para tu pedido ${facts.numberLabel}:`,
      input.changes.map((line) => `• ${line}`).join('\n'),
      `Confírmalos o dile que no desde tu pedido antes del ${input.deadlineLabel}. Si no respondes, el pedido se cancela y no pagas nada.`,
    ],
    { label: 'Ver los cambios', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    'Confirma los cambios de tu pedido',
  );
  return {
    to: input.to,
    category: 'online_order_change_asked',
    subject: `${facts.shopName} cambió tu pedido ${facts.numberLabel}: confírmalo`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** A chi compra (M3-2): la richiesta aspetta ancora la sua risposta e l'ordine scade presto. */
export function orderChangeReminderEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  deadlineLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} cambió tu pedido ${facts.numberLabel} y espera tu respuesta.`,
      `Si no lo confirmas antes del ${input.deadlineLabel}, el pedido se cancela y no pagas nada.`,
    ],
    { label: 'Ver los cambios', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    'Tu pedido espera tu respuesta',
  );
  return {
    to: input.to,
    category: 'online_order_change_reminder',
    subject: `Confirma los cambios de tu pedido ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * A propietari e gerenti (M3-2): chi compra ha confermato i cambi (l'ordine è accettato) o ha detto
 * «No, gracias» (l'ordine torna alla fioreria). Mai il motivo scritto da chi compra.
 */
export function orderChangeAnsweredShopEmail(input: {
  to: string;
  buyerName: string;
  facts: OnlineOrderEmailFacts;
  answer: 'CONFIRMED' | 'DECLINED';
  url: string;
}): EmailMessage {
  const { facts } = input;
  const confirmed = input.answer === 'CONFIRMED';
  const body = plainAndHtml(
    'Hola:',
    confirmed
      ? [
          `${input.buyerName} confirmó los cambios del pedido ${facts.numberLabel} (${modeLine(facts)}).`,
          'El pedido está aceptado y ya le enviamos cómo pagar.',
        ]
      : [
          `${input.buyerName} no aceptó los cambios del pedido ${facts.numberLabel}.`,
          'Puedes cambiarlo de nuevo y pedirle que lo confirme, o rechazarlo.',
        ],
    { label: 'Ver el pedido', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    confirmed ? 'El cliente confirmó los cambios' : 'El cliente no aceptó los cambios',
  );
  return {
    to: input.to,
    category: confirmed ? 'online_order_change_confirmed' : 'online_order_change_declined',
    subject: confirmed
      ? `El cliente confirmó el pedido ${facts.numberLabel}`
      : `El cliente no aceptó los cambios del pedido ${facts.numberLabel}`,
    ...body,
  };
}

/** A chi compra: la fioreria ha scritto sull'ordine. Mai il testo del messaggio. */
export function orderMessageForBuyerEmail(input: {
  to: string;
  name: string;
  shopName: string;
  numberLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `Tienes un mensaje nuevo de ${input.shopName} sobre tu pedido ${input.numberLabel}.`,
      'Lo puedes leer y responder en tu cuenta.',
    ],
    { label: 'Ver el mensaje', url: input.url },
    `Recibiste este correo porque hiciste un pedido en ${BRAND.productName}.`,
    'Tienes un mensaje nuevo',
  );
  return {
    to: input.to,
    category: 'order_message_buyer',
    subject: `${input.shopName} te escribió sobre tu pedido ${input.numberLabel}`,
    fromName: input.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** A propietari e gerenti: chi ha fatto l'ordine ha scritto. Mai il testo del messaggio. */
export function orderMessageForShopEmail(input: {
  to: string;
  buyerName: string;
  shopName: string;
  numberLabel: string;
  url: string;
}): EmailMessage {
  const body = plainAndHtml(
    'Hola:',
    [
      `${input.buyerName} te escribió sobre el pedido ${input.numberLabel}.`,
      `Respóndele desde ${BRAND.productName}: el cliente lo lee en su cuenta.`,
    ],
    { label: 'Ver el mensaje', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${input.shopName}.`,
    'Mensaje de un cliente',
  );
  return {
    to: input.to,
    category: 'order_message_shop',
    subject: `Mensaje del cliente sobre el pedido ${input.numberLabel}`,
    ...body,
  };
}

/** A propietari e gerenti: un ordine online da accettare scade prima del prossimo giro. */
export function pendingOrderReminderEmail(input: {
  to: string;
  buyerName: string;
  facts: OnlineOrderEmailFacts;
  deadlineLabel: string;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    'Hola:',
    [
      `${input.buyerName} hizo el pedido ${facts.numberLabel} (${modeLine(facts)}) y todavía nadie lo aceptó.`,
      `Si no lo aceptas o rechazas antes del ${input.deadlineLabel}, se cancela solo y le avisamos al cliente.`,
    ],
    { label: 'Ver y aceptar', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    'Un pedido está por cancelarse',
  );
  return {
    to: input.to,
    category: 'online_order_reminder',
    subject: `El pedido ${facts.numberLabel} se cancela pronto`,
    ...body,
  };
}

/**
 * A propietari e gerenti: un ordine online si è annullato da solo perché nessuno l'ha accettato,
 * o perché chi compra non ha confermato in tempo i cambi (`unconfirmed`, M3-2).
 */
export function onlineOrderExpiredShopEmail(input: {
  to: string;
  buyerName: string;
  facts: OnlineOrderEmailFacts;
  url: string;
  unconfirmed?: boolean;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    'Hola:',
    [
      input.unconfirmed
        ? `${input.buyerName} no confirmó a tiempo los cambios del pedido ${facts.numberLabel} (${modeLine(facts)}): se canceló solo y le avisamos al cliente.`
        : `Nadie aceptó a tiempo el pedido ${facts.numberLabel} de ${input.buyerName} (${modeLine(facts)}): se canceló solo y le avisamos al cliente.`,
    ],
    { label: 'Ver el pedido', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    input.unconfirmed ? 'Pedido cancelado sin confirmación' : 'Pedido cancelado sin respuesta',
  );
  return {
    to: input.to,
    category: 'online_order_expired_shop',
    subject: `Se canceló el pedido ${facts.numberLabel}`,
    ...body,
  };
}

// -----------------------------------------------------------------------------
// Richieste di servizi della vetrina (M5, ADR-089)
// -----------------------------------------------------------------------------

/** Quello che dicono tutte le email di una richiesta. */
export interface ServiceRequestEmailFacts {
  readonly shopName: string;
  /** «SOL-0003». */
  readonly numberLabel: string;
  /** Il nome del servizio nella lingua del mercato (es. «Eventos y bodas»). */
  readonly serviceName: string;
}

/** A chi compra, appena manda la richiesta: la fioreria risponde nell'app e per email. */
export function serviceRequestReceivedEmail(input: {
  to: string;
  name: string;
  facts: ServiceRequestEmailFacts;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} recibió tu solicitud ${facts.numberLabel} de «${facts.serviceName}».`,
      'La florería la revisa y te responde desde tu cuenta; te avisamos por correo. Todavía no pagues nada.',
    ],
    { label: 'Ver mi solicitud', url: input.url },
    `Recibiste este correo porque enviaste una solicitud en ${BRAND.productName}.`,
    'Recibimos tu solicitud',
  );
  return {
    to: input.to,
    category: 'service_request_received',
    subject: `Recibimos tu solicitud ${facts.numberLabel} para ${facts.shopName}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * A propietari e gerenti: una richiesta nuova. Servizio, data e zona (mai l'indirizzo intero né il
 * messaggio di chi compra: si leggono nell'app).
 */
export function newServiceRequestShopEmail(input: {
  to: string;
  buyerName: string;
  facts: ServiceRequestEmailFacts;
  /** La data chiesta, già scritta (es. «sábado 20 de diciembre»), o null. */
  dateLabel: string | null;
  /** Colonia e città, o null. */
  zone: string | null;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    'Hola:',
    [
      `${input.buyerName} te envió la solicitud ${facts.numberLabel} de «${facts.serviceName}» desde tu tienda en línea.`,
      ...(input.dateLabel ? [`Fecha: ${input.dateLabel}.`] : []),
      ...(input.zone ? [`Zona: ${input.zone}.`] : []),
      'Revisa los detalles y las fotos en la app y responde al cliente.',
    ],
    { label: 'Ver la solicitud', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    'Nueva solicitud',
  );
  return {
    to: input.to,
    category: 'service_request_new',
    subject: `Nueva solicitud ${facts.numberLabel}: ${facts.serviceName}`,
    ...body,
  };
}

/** A chi compra: la fioreria non può, con il suo motivo. */
export function serviceRequestDeclinedEmail(input: {
  to: string;
  name: string;
  facts: ServiceRequestEmailFacts;
  reason: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} no puede atender tu solicitud ${facts.numberLabel} de «${facts.serviceName}».`,
      `Motivo: ${input.reason}`,
      'No tienes que pagar nada.',
    ],
    { label: 'Ver mi solicitud', url: input.url },
    `Recibiste este correo porque enviaste una solicitud en ${BRAND.productName}.`,
    'Tu solicitud no se realizará',
  );
  return {
    to: input.to,
    category: 'service_request_declined',
    subject: `${facts.shopName} no puede atender tu solicitud ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** A propietari e gerenti: chi compra ha annullato la sua richiesta. */
export function serviceRequestCancelledShopEmail(input: {
  to: string;
  buyerName: string;
  facts: ServiceRequestEmailFacts;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    'Hola:',
    [
      `${input.buyerName} canceló la solicitud ${facts.numberLabel} de «${facts.serviceName}».`,
      'Ya no tienes que responderla.',
    ],
    { label: 'Ver la solicitud', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    'Solicitud cancelada',
  );
  return {
    to: input.to,
    category: 'service_request_cancelled',
    subject: `Se canceló la solicitud ${facts.numberLabel}`,
    ...body,
  };
}

// -----------------------------------------------------------------------------
// Preventivo e messaggi delle richieste (M5-2, ADR-089)
// -----------------------------------------------------------------------------

/** A chi compra: la fioreria ha inviato il preventivo della sua richiesta. */
export function serviceQuoteSentEmail(input: {
  to: string;
  name: string;
  facts: ServiceRequestEmailFacts;
  /** «COT-0007». */
  quoteNumber: string;
  /** Il totale già scritto (es. «$12,500.00»). */
  totalLabel: string;
  /** «viernes 12 de diciembre», o null senza scadenza. */
  validUntilLabel: string | null;
  url: string;
  replyTo: string | null;
  /**
   * M7-1 «Flores cada semana»: la cotización vale per una consegna e si ripete. Il prezzo di ogni
   * consegna (con l'envío) e il piano in una frase («Cada jueves, de 10:00 a 14:00, …»).
   */
  weekly?: { readonly perDeliveryLabel: string; readonly planSentence: string } | null;
}): EmailMessage {
  const { facts } = input;
  const price = input.weekly
    ? [
        `Por entrega: ${input.weekly.perDeliveryLabel}.`,
        `${input.weekly.planSentence}.`,
        `Pagas cada entrega directo a ${facts.shopName}: no se cobra nada por adelantado.`,
      ]
    : [`Total: ${input.totalLabel}.`];
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} te envió la cotización ${input.quoteNumber} para tu solicitud ${facts.numberLabel} de «${facts.serviceName}».`,
      ...price,
      ...(input.validUntilLabel ? [`Es válida hasta el ${input.validUntilLabel}.`] : []),
      'Revísala en tu cuenta: ahí la aceptas o le dices a la florería que no.',
    ],
    { label: 'Ver la cotización', url: input.url },
    `Recibiste este correo porque enviaste una solicitud en ${BRAND.productName}.`,
    'Tienes una cotización',
  );
  return {
    to: input.to,
    category: 'service_request_quote_sent',
    subject: `${facts.shopName} te envió la cotización ${input.quoteNumber} para tu solicitud ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * A proprietari e gerenti: chi compra ha accettato il preventivo o ha detto «No, gracias». Mai il
 * motivo scritto da chi compra: si legge nell'app.
 */
export function serviceQuoteAnsweredShopEmail(input: {
  to: string;
  buyerName: string;
  facts: ServiceRequestEmailFacts;
  quoteNumber: string;
  accepted: boolean;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    'Hola:',
    input.accepted
      ? [
          `${input.buyerName} aceptó la cotización ${input.quoteNumber} de la solicitud ${facts.numberLabel} («${facts.serviceName}»).`,
          'Crea el pedido desde la solicitud: el cliente lo sigue en su cuenta.',
        ]
      : [
          `${input.buyerName} no aceptó la cotización ${input.quoteNumber} de la solicitud ${facts.numberLabel} («${facts.serviceName}»).`,
          'Mira su respuesta en la app: puedes enviarle otra cotización o rechazar la solicitud.',
        ],
    { label: 'Ver la solicitud', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    input.accepted ? 'Cotización aceptada' : 'Cotización no aceptada',
  );
  return {
    to: input.to,
    category: input.accepted ? 'service_request_quote_accepted' : 'service_request_quote_declined',
    subject: input.accepted
      ? `El cliente aceptó la cotización ${input.quoteNumber} (${facts.numberLabel})`
      : `El cliente no aceptó la cotización ${input.quoteNumber} (${facts.numberLabel})`,
    ...body,
  };
}

/**
 * M6-1: a chi ha prenotato Floral Care, quando la fioreria accetta. Il contratto è già in corso:
 * prima visita e prezzo per visita; tutto il resto in Mi Floral Care.
 */
export function careBookingAcceptedEmail(input: {
  to: string;
  name: string;
  facts: ServiceRequestEmailFacts;
  /** «martes 8 de diciembre, 9:00–11:00», o null se la prima visita è da fissare. */
  firstVisitLabel: string | null;
  /** «$610.00 por visita». */
  priceLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} aceptó tu reserva de Floral Care ${facts.numberLabel}.`,
      ...(input.firstVisitLabel ? [`Primera visita: ${input.firstVisitLabel}.`] : []),
      `Precio: ${input.priceLabel}. Lo pagas directo a la florería.`,
      'En la primera visita la florería revisa tus plantas: si son distintas, te propone el precio nuevo y tú decides.',
      'Tus visitas, cobros y mensajes están en Mi Floral Care, en tu cuenta.',
    ],
    { label: 'Ver mi Floral Care', url: input.url },
    `Recibiste este correo porque reservaste Floral Care en ${BRAND.productName}.`,
    'Tu Floral Care empieza',
  );
  return {
    to: input.to,
    category: 'care_booking_accepted',
    subject: `${facts.shopName} aceptó tu reserva de Floral Care ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** M6-1: a chi ha prenotato, quando la fioreria propone un altro orario (mai il messaggio). */
export function careBookingProposalEmail(input: {
  to: string;
  name: string;
  facts: ServiceRequestEmailFacts;
  priceLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} te propone otro horario para tu reserva de Floral Care ${facts.numberLabel}.`,
      `Precio con el horario nuevo: ${input.priceLabel}.`,
      'Revísalo en tu cuenta: ahí lo aceptas o le dices a la florería que no.',
    ],
    { label: 'Ver la propuesta', url: input.url },
    `Recibiste este correo porque reservaste Floral Care en ${BRAND.productName}.`,
    'Otro horario para tu reserva',
  );
  return {
    to: input.to,
    category: 'care_booking_proposal',
    subject: `${facts.shopName} te propone otro horario para tu reserva ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** M6-1: a proprietari e gerenti, la risposta di chi compra alla proposta (mai il motivo). */
export function careBookingProposalAnsweredShopEmail(input: {
  to: string;
  buyerName: string;
  facts: ServiceRequestEmailFacts;
  accepted: boolean;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    'Hola:',
    input.accepted
      ? [
          `${input.buyerName} aceptó el horario que propusiste para la reserva de Floral Care ${facts.numberLabel}.`,
          'Acepta la reserva en la app: el contrato empieza solo, con sus visitas.',
        ]
      : [
          `${input.buyerName} no aceptó el horario que propusiste para la reserva de Floral Care ${facts.numberLabel}.`,
          'Mira su respuesta en la app: puedes proponer otro o rechazar la reserva.',
        ],
    { label: 'Ver la reserva', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    input.accepted ? 'Horario aceptado' : 'Horario no aceptado',
  );
  return {
    to: input.to,
    category: input.accepted ? 'care_booking_proposal_accepted' : 'care_booking_proposal_declined',
    subject: input.accepted
      ? `El cliente aceptó el horario propuesto (${facts.numberLabel})`
      : `El cliente no aceptó el horario propuesto (${facts.numberLabel})`,
    ...body,
  };
}

/** A chi compra: la fioreria ha scritto sulla richiesta. Mai il testo del messaggio. */
export function serviceRequestMessageForBuyerEmail(input: {
  to: string;
  name: string;
  facts: ServiceRequestEmailFacts;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `Tienes un mensaje nuevo de ${facts.shopName} sobre tu solicitud ${facts.numberLabel}.`,
      'Lo puedes leer y responder en tu cuenta.',
    ],
    { label: 'Ver el mensaje', url: input.url },
    `Recibiste este correo porque enviaste una solicitud en ${BRAND.productName}.`,
    'Tienes un mensaje nuevo',
  );
  return {
    to: input.to,
    category: 'service_request_message_buyer',
    subject: `${facts.shopName} te escribió sobre tu solicitud ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** A proprietari e gerenti: chi ha fatto la richiesta ha scritto. Mai il testo del messaggio. */
export function serviceRequestMessageForShopEmail(input: {
  to: string;
  buyerName: string;
  facts: ServiceRequestEmailFacts;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    'Hola:',
    [
      `${input.buyerName} te escribió sobre la solicitud ${facts.numberLabel} («${facts.serviceName}»).`,
      `Respóndele desde ${BRAND.productName}: el cliente lo lee en su cuenta.`,
    ],
    { label: 'Ver el mensaje', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    'Mensaje de un cliente',
  );
  return {
    to: input.to,
    category: 'service_request_message_shop',
    subject: `Mensaje del cliente sobre la solicitud ${facts.numberLabel}`,
    ...body,
  };
}

// -----------------------------------------------------------------------------
// «Flores cada semana» (marketplace M7-1, ADR-095): a chi compra, nella lingua del mercato
// -----------------------------------------------------------------------------

/** Quello che serve a ogni email dell'abbonamento. */
export interface DeliverySubscriptionEmailFacts {
  readonly shopName: string;
  /** «SUS-0012». */
  readonly numberLabel: string;
}

/** L'abbonamento è nato: da quando, il piano in una frase, il prezzo di ogni consegna. */
export function deliverySubscriptionStartedEmail(input: {
  to: string;
  name: string;
  facts: DeliverySubscriptionEmailFacts;
  /** «jueves 7 de enero». */
  firstDeliveryLabel: string;
  /** «Cada jueves, de 10:00 a 14:00, desde el 7 de enero de 2027, por 3 meses (13 entregas), …». */
  planSentence: string;
  perDeliveryLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} confirmó tu suscripción ${facts.numberLabel}: ${input.planSentence}.`,
      `Por entrega: ${input.perDeliveryLabel}. Pagas cada entrega directo a ${facts.shopName}: no se cobra nada por adelantado.`,
      'Cada semana tu pedido se crea solo, 2 días antes de la entrega, y te avisamos por correo.',
      'Puedes saltar una entrega hasta 3 días antes, o cancelar la suscripción cuando quieras, desde tu cuenta.',
    ],
    { label: 'Ver mi suscripción', url: input.url },
    `Recibiste este correo porque aceptaste una cotización en ${BRAND.productName}.`,
    'Tu suscripción empieza',
  );
  return {
    to: input.to,
    category: 'delivery_subscription_started',
    subject: `Tu suscripción con ${facts.shopName} empieza el ${input.firstDeliveryLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** Il pedido della settimana è nato da solo, già confermato: quando, totale e come pagare. */
export function subscriptionOrderCreatedEmail(input: {
  to: string;
  name: string;
  facts: OnlineOrderEmailFacts;
  subscriptionLabel: string;
  /** Forme di pagamento già tradotte (es. "Transferencia, Efectivo"). */
  paymentMethods: readonly string[];
  paymentInstructions: string | null;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const payment =
    input.paymentMethods.length > 0
      ? `Cómo pagar: ${input.paymentMethods.join(', ')}.`
      : 'La florería te contactará para acordar el pago.';
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `Ya está tu pedido de esta semana de la suscripción ${input.subscriptionLabel}: ${facts.numberLabel}, ${modeLine(facts)}. Total: ${facts.totalLabel}.`,
      payment,
      ...(input.paymentInstructions ? [input.paymentInstructions] : []),
      `Le pagas directamente a la florería: ${BRAND.productName} no recibe tu dinero.`,
      `Si esta semana no lo quieres, escríbele a ${facts.shopName} desde el pedido.`,
    ],
    { label: 'Ver mi pedido', url: input.url },
    `Recibiste este correo porque tienes una suscripción en ${BRAND.productName}.`,
    'Tu pedido de esta semana',
  );
  return {
    to: input.to,
    category: 'subscription_order_created',
    subject: `Tu pedido de esta semana: ${facts.numberLabel} para el ${facts.when}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * Una consegna saltata dalla fioreria (`SHOP`) o per il giorno chiuso (`CLOSED`): quella settimana
 * non c'è consegna e non si paga niente. Mai la nota della fioreria.
 */
export function subscriptionDeliverySkippedEmail(input: {
  to: string;
  name: string;
  facts: DeliverySubscriptionEmailFacts;
  reason: 'SHOP' | 'CLOSED';
  /** «jueves 14 de enero». */
  dateLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const first =
    input.reason === 'CLOSED'
      ? `${facts.shopName} cierra el ${input.dateLabel}, así que esa semana no hay entrega de tu suscripción ${facts.numberLabel}.`
      : `${facts.shopName} no podrá hacer la entrega del ${input.dateLabel} de tu suscripción ${facts.numberLabel}: esa semana no hay entrega.`;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [first, 'No se cobra nada por esa semana. Las demás entregas siguen igual.'],
    { label: 'Ver mi suscripción', url: input.url },
    `Recibiste este correo porque tienes una suscripción en ${BRAND.productName}.`,
    'Una semana sin entrega',
  );
  return {
    to: input.to,
    category: 'subscription_delivery_skipped',
    subject: `Sin entrega el ${input.dateLabel}: ${facts.shopName}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** La fioreria ha rimesso una consegna che aveva saltato (anche un giorno chiuso). */
export function subscriptionDeliveryRestoredEmail(input: {
  to: string;
  name: string;
  facts: DeliverySubscriptionEmailFacts;
  dateLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} sí hará la entrega del ${input.dateLabel} de tu suscripción ${facts.numberLabel}: vuelve a estar en programa.`,
    ],
    { label: 'Ver mi suscripción', url: input.url },
    `Recibiste este correo porque tienes una suscripción en ${BRAND.productName}.`,
    'La entrega sigue en pie',
  );
  return {
    to: input.to,
    category: 'subscription_delivery_restored',
    subject: `La entrega del ${input.dateLabel} sigue en pie`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * L'abbonamento è finito: terminato dalla fioreria (con il suo messaggio facoltativo) o per la sua
 * durata. Con il link per chiederlo di nuovo, se il servizio è ancora in vetrina.
 */
export function deliverySubscriptionEndedEmail(input: {
  to: string;
  name: string;
  facts: DeliverySubscriptionEmailFacts;
  reason: 'SHOP' | 'TERM';
  message: string | null;
  againUrl: string | null;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const paragraphs =
    input.reason === 'SHOP'
      ? [
          `${facts.shopName} terminó tu suscripción ${facts.numberLabel}: ya no se crean más pedidos.`,
          ...(input.message ? [`Mensaje de la florería: ${input.message}`] : []),
          'Si ya se creó el pedido de esta semana, sigue en pie: si no lo quieres, escríbele a la florería desde ese pedido.',
        ]
      : [
          `Tu suscripción ${facts.numberLabel} con ${facts.shopName} terminó: ya pasó la última entrega del plan.`,
        ];
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      ...paragraphs,
      ...(input.againUrl
        ? [`¿Quieres seguir recibiendo flores? Pídela otra vez: ${input.againUrl}`]
        : []),
    ],
    { label: 'Ver mi suscripción', url: input.url },
    `Recibiste este correo porque tenías una suscripción en ${BRAND.productName}.`,
    'Tu suscripción terminó',
  );
  return {
    to: input.to,
    category: 'delivery_subscription_ended',
    subject:
      input.reason === 'SHOP'
        ? `${facts.shopName} terminó tu suscripción ${facts.numberLabel}`
        : `Tu suscripción ${facts.numberLabel} terminó`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * M7-2: la fioreria ha messo in pausa l'abbonamento: da quale consegna e, se c'è, quella del
 * ritorno. Si paga solo quello che si riceve: la pausa non costa niente.
 */
export function deliverySubscriptionPausedEmail(input: {
  to: string;
  name: string;
  facts: DeliverySubscriptionEmailFacts;
  /** «jueves 14 de enero»: la prima consegna in pausa. */
  fromLabel: string;
  /** La prima consegna dopo la pausa, o null: finché la fioreria non la riprende. */
  backLabel: string | null;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} pausó tu suscripción ${facts.numberLabel}: no hay entregas desde el ${input.fromLabel}.`,
      input.backLabel
        ? `Las entregas vuelven el ${input.backLabel}.`
        : `Las entregas vuelven cuando ${facts.shopName} la reanude: te avisamos.`,
      'Solo pagas las entregas que recibes: la pausa no tiene costo.',
    ],
    { label: 'Ver mi suscripción', url: input.url },
    `Recibiste este correo porque tienes una suscripción en ${BRAND.productName}.`,
    'Tu suscripción está en pausa',
  );
  return {
    to: input.to,
    category: 'delivery_subscription_paused',
    subject: `Tu suscripción con ${facts.shopName} queda en pausa desde el ${input.fromLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/** M7-2: la fioreria ha ripreso l'abbonamento (o annullato la pausa): la prossima consegna. */
export function deliverySubscriptionResumedEmail(input: {
  to: string;
  name: string;
  facts: DeliverySubscriptionEmailFacts;
  /** «jueves 14 de enero»: la prima consegna dopo la ripresa. */
  nextLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} reanudó tu suscripción ${facts.numberLabel}: la próxima entrega es el ${input.nextLabel}.`,
    ],
    { label: 'Ver mi suscripción', url: input.url },
    `Recibiste este correo porque tienes una suscripción en ${BRAND.productName}.`,
    'Tu suscripción sigue',
  );
  return {
    to: input.to,
    category: 'delivery_subscription_resumed',
    subject: `Tu suscripción con ${facts.shopName} sigue el ${input.nextLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * M7-2, a proprietari e gerenti: chi compra ha messo in pausa (o ripreso) il suo abbonamento dal
 * conto. Le consegne in pausa non diventano ordini; l'ordine già nato resta.
 */
export function deliverySubscriptionPauseShopEmail(input: {
  to: string;
  buyerName: string;
  facts: DeliverySubscriptionEmailFacts;
  /** `PAUSED`: dalla consegna del…; `RESUMED`: ripresa (o la pausa in programma annullata). */
  kind: 'PAUSED' | 'RESUMED';
  /** PAUSED: la prima consegna in pausa; RESUMED: la prossima consegna. */
  dateLabel: string;
  /** PAUSED: la prima consegna dopo la pausa, o null (finché non la riprende). */
  backLabel: string | null;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const lines =
    input.kind === 'PAUSED'
      ? [
          `${input.buyerName} pausó su suscripción ${facts.numberLabel} desde la entrega del ${input.dateLabel}.`,
          input.backLabel
            ? `Las entregas vuelven el ${input.backLabel}.`
            : 'Las entregas vuelven cuando la reanude.',
          'En pausa no se crean pedidos; si ya se creó uno, sigue en pie.',
        ]
      : [
          `${input.buyerName} reanudó su suscripción ${facts.numberLabel}: la próxima entrega es el ${input.dateLabel}.`,
        ];
  const body = plainAndHtml(
    'Hola:',
    lines,
    { label: 'Ver la suscripción', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    input.kind === 'PAUSED' ? 'Suscripción en pausa' : 'Suscripción reanudada',
  );
  return {
    to: input.to,
    category:
      input.kind === 'PAUSED'
        ? 'delivery_subscription_paused_shop'
        : 'delivery_subscription_resumed_shop',
    subject:
      input.kind === 'PAUSED'
        ? `${input.buyerName} pausó la suscripción ${facts.numberLabel}`
        : `${input.buyerName} reanudó la suscripción ${facts.numberLabel}`,
    ...body,
  };
}

/**
 * A proprietari e gerenti: chi compra ha annullato il suo abbonamento dal conto. Non nascono più
 * ordini; quello già nato della settimana resta (lo si guarda nell'app).
 */
export function deliverySubscriptionCancelledShopEmail(input: {
  to: string;
  buyerName: string;
  facts: DeliverySubscriptionEmailFacts;
  /** `BUYER`: annullato da chi compra; `ACCOUNT_DELETED`: ha eliminato il suo conto. */
  reason: 'BUYER' | 'ACCOUNT_DELETED';
  url: string;
}): EmailMessage {
  const { facts } = input;
  const first =
    input.reason === 'BUYER'
      ? `${input.buyerName} canceló su suscripción ${facts.numberLabel}: ya no se crean más pedidos.`
      : `${input.buyerName} eliminó su cuenta, así que su suscripción ${facts.numberLabel} terminó: ya no se crean más pedidos.`;
  const body = plainAndHtml(
    'Hola:',
    [
      first,
      'Si ya se creó el pedido de esta semana, sigue en pie: revisa con el cliente si lo quiere.',
    ],
    { label: 'Ver la suscripción', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    'Suscripción cancelada',
  );
  return {
    to: input.to,
    category: 'delivery_subscription_cancelled',
    subject: `Se canceló la suscripción ${facts.numberLabel}`,
    ...body,
  };
}

/**
 * M7-2, a chi ha il conto: la fioreria propone un cambio dell'abbonamento (voci, prezzi, orario,
 * consegna o ritiro). Il prezzo di ogni consegna prima e dopo; mai il messaggio della fioreria (si
 * legge nella pagina). Vale solo se lo accetta; senza risposta l'abbonamento resta com'è.
 */
export function deliverySubscriptionChangeProposedEmail(input: {
  to: string;
  name: string;
  facts: DeliverySubscriptionEmailFacts;
  /** «$730.00» e «$780.00»: il prezzo di ogni consegna prima e dopo il cambio. */
  beforeLabel: string;
  afterLabel: string;
  url: string;
  replyTo: string | null;
}): EmailMessage {
  const { facts } = input;
  const price =
    input.beforeLabel === input.afterLabel
      ? `El precio por entrega no cambia: ${input.afterLabel}.`
      : `Precio por entrega: antes ${input.beforeLabel}, ahora ${input.afterLabel}.`;
  const body = plainAndHtml(
    `Hola ${input.name}:`,
    [
      `${facts.shopName} te propone un cambio en tu suscripción ${facts.numberLabel}.`,
      price,
      'Revisa qué cambia y acéptalo o dile que no desde tu cuenta. Solo vale si lo aceptas, desde la próxima entrega que aún no tiene pedido. Si no respondes, tu suscripción sigue como está.',
    ],
    { label: 'Ver el cambio', url: input.url },
    `Recibiste este correo porque tienes una suscripción en ${BRAND.productName}.`,
    'Un cambio en tu suscripción',
  );
  return {
    to: input.to,
    category: 'delivery_subscription_change_proposed',
    subject: `${facts.shopName} te propone un cambio en tu suscripción ${facts.numberLabel}`,
    fromName: facts.shopName,
    ...(input.replyTo ? { replyTo: input.replyTo } : {}),
    ...body,
  };
}

/**
 * M7-2, a proprietari e gerenti: chi compra ha accettato il cambio (vale dalla consegna detta) o ha
 * detto «No, gracias» (l'abbonamento resta com'era). Mai il motivo scritto da chi compra.
 */
export function deliverySubscriptionChangeAnsweredShopEmail(input: {
  to: string;
  buyerName: string;
  facts: DeliverySubscriptionEmailFacts;
  accepted: boolean;
  /** Accettato: la prima consegna con le condizioni nuove («jueves 14 de enero»), o null. */
  effectiveLabel: string | null;
  url: string;
}): EmailMessage {
  const { facts } = input;
  const lines = input.accepted
    ? [
        `${input.buyerName} aceptó el cambio de su suscripción ${facts.numberLabel}.`,
        input.effectiveLabel
          ? `Ya está aplicado: vale desde la entrega del ${input.effectiveLabel}. Los pedidos ya creados siguen como estaban.`
          : 'Ya está aplicado. Los pedidos ya creados siguen como estaban.',
      ]
    : [
        `${input.buyerName} dijo que no al cambio de su suscripción ${facts.numberLabel}: sigue como estaba.`,
        'Abre la suscripción para dejarla como está o proponer otro cambio.',
      ];
  const body = plainAndHtml(
    'Hola:',
    lines,
    { label: 'Ver la suscripción', url: input.url },
    `Recibes este correo porque eres propietario/a o gerente de ${facts.shopName}.`,
    input.accepted ? 'Cambio aceptado' : 'Cambio no aceptado',
  );
  return {
    to: input.to,
    category: input.accepted
      ? 'delivery_subscription_change_accepted'
      : 'delivery_subscription_change_declined',
    subject: input.accepted
      ? `${input.buyerName} aceptó el cambio de la suscripción ${facts.numberLabel}`
      : `${input.buyerName} no aceptó el cambio de la suscripción ${facts.numberLabel}`,
    ...body,
  };
}
