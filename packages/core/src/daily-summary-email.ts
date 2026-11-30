/**
 * L'email del riassunto del giorno per la squadra (ADR-096): ordini e visite di oggi, i numeri di
 * domani e le date speciali dei clienti dei prossimi 7 giorni, con i pulsanti a Ordini → Giorno e
 * all'Agenda. Nella lingua del mercato della fioreria, come le altre email alla squadra (ADR-042),
 * con il testo nelle tre lingue come `care-email.ts`.
 *
 * Ogni parte c'è solo se il ruolo di chi legge la può vedere (la decide `buildDailySummary` del
 * dominio). In fondo il motivo, il link a «Le mie notifiche» e lo «spegni» con un clic
 * (`List-Unsubscribe`, RFC 8058), come i promemoria di chi compra. Mai telefoni, indirizzi o note:
 * il numero dell'ordine, la fascia, la colonia e i nomi dei clienti che la squadra vede già
 * nell'app. Testo semplice + HTML minimale con stili inline; ogni valore dinamico passa dall'escape.
 */
import {
  addDays,
  formatTimeOfDay,
  type CalendarDate,
  type DailySummary,
  type DailySummaryOccasionRow,
  type FulfillmentMode,
  type SupportedLocale,
} from '@floral/domain';
import type { EmailMessage } from './mailer';

export interface DailySummaryEmailInput {
  readonly locale: SupportedLocale;
  readonly to: string;
  /** Il nome di chi riceve (vuoto: il saluto senza nome). */
  readonly name: string;
  readonly shopName: string;
  /** Il giorno della fioreria: il titolo e le date speciali («el domingo 6 de diciembre»). */
  readonly today: CalendarDate;
  readonly summary: DailySummary;
  readonly links: {
    /** Ordini → Giorno di oggi. */
    readonly day: string;
    /** L'Agenda di Floral Care di oggi. */
    readonly agenda: string;
    /** «Le mie notifiche» nel gestionale. */
    readonly notifications: string;
    /** La pagina per spegnere il riassunto e l'indirizzo per farlo con un clic (RFC 8058). */
    readonly offPage: string;
    readonly offOneClick: string;
  };
}

type Plural = (count: number) => string;

interface DailySummaryCopy {
  readonly subject: (day: string, shop: string) => string;
  readonly title: (day: string) => string;
  readonly greeting: (name: string) => string;
  readonly ordersTitle: string;
  readonly ordersEmpty: string;
  readonly orders: Plural;
  readonly deliveries: Plural;
  readonly pickups: Plural;
  readonly pending: Plural;
  readonly ordersMine: Plural;
  readonly mode: Readonly<Record<FulfillmentMode, string>>;
  readonly anyTime: string;
  readonly from: (time: string) => string;
  readonly toAccept: string;
  readonly you: string;
  readonly dayButton: string;
  readonly visitsTitle: string;
  readonly visitsEmpty: string;
  readonly visits: Plural;
  readonly visitsMine: Plural;
  readonly unassigned: string;
  readonly agendaButton: string;
  readonly tomorrow: (parts: readonly string[]) => string;
  readonly tomorrowEmpty: string;
  readonly occasionsTitle: string;
  readonly today: string;
  readonly tomorrowDay: string;
  readonly inDays: (days: number, day: string) => string;
  readonly occasion: Readonly<Record<'BIRTHDAY' | 'ANNIVERSARY' | 'CUSTOM', string>>;
  readonly more: (count: number) => string;
  readonly reason: (shop: string) => string;
  readonly settings: string;
  readonly off: string;
}

const COPY: Readonly<Record<SupportedLocale, DailySummaryCopy>> = {
  'es-MX': {
    subject: (day, shop) => `Resumen del ${day} · ${shop}`,
    title: (day) => `Tu resumen del ${day}`,
    greeting: (name) => (name ? `Hola, ${name}:` : 'Hola:'),
    ordersTitle: 'Pedidos de hoy',
    ordersEmpty: 'Hoy no hay pedidos por entregar ni recoger.',
    orders: (n) => (n === 1 ? '1 pedido' : `${n} pedidos`),
    deliveries: (n) => `${n} a domicilio`,
    pickups: (n) => `${n} para recoger`,
    pending: (n) => `${n} por aceptar`,
    ordersMine: (n) => (n === 1 ? '1 asignado a ti' : `${n} asignados a ti`),
    mode: { DELIVERY: 'A domicilio', PICKUP: 'Recoger en tienda' },
    anyTime: 'A cualquier hora',
    from: (time) => `Desde las ${time}`,
    toAccept: 'por aceptar',
    you: '(tú)',
    dayButton: 'Ver el día',
    visitsTitle: 'Visitas de Floral Care de hoy',
    visitsEmpty: 'Hoy no hay visitas.',
    visits: (n) => (n === 1 ? '1 visita' : `${n} visitas`),
    visitsMine: (n) => (n === 1 ? '1 tuya' : `${n} tuyas`),
    unassigned: 'sin asignar',
    agendaButton: 'Ver la agenda',
    tomorrow: (parts) => `Mañana: ${parts.join(' · ')}.`,
    tomorrowEmpty: 'Mañana: nada por ahora.',
    occasionsTitle: 'Fechas especiales de tus clientes',
    today: 'Hoy',
    tomorrowDay: 'Mañana',
    inDays: (days, day) => `En ${days} días, ${day}`,
    occasion: { BIRTHDAY: 'Cumpleaños', ANNIVERSARY: 'Aniversario', CUSTOM: 'Fecha especial' },
    more: (n) => `y ${n} más`,
    reason: (shop) => `Recibes este resumen porque está activado en «Mis avisos» de ${shop}.`,
    settings: 'Cambiar mis avisos',
    off: 'Ya no quiero este resumen',
  },
  'it-IT': {
    subject: (day, shop) => `Riassunto di ${day} · ${shop}`,
    title: (day) => `Il tuo riassunto di ${day}`,
    greeting: (name) => (name ? `Ciao ${name},` : 'Ciao,'),
    ordersTitle: 'Ordini di oggi',
    ordersEmpty: 'Oggi non ci sono ordini da consegnare o ritirare.',
    orders: (n) => (n === 1 ? '1 ordine' : `${n} ordini`),
    deliveries: (n) => `${n} a domicilio`,
    pickups: (n) => `${n} da ritirare`,
    pending: (n) => `${n} da accettare`,
    ordersMine: (n) => (n === 1 ? '1 assegnato a te' : `${n} assegnati a te`),
    mode: { DELIVERY: 'A domicilio', PICKUP: 'Ritiro in negozio' },
    anyTime: 'A qualsiasi ora',
    from: (time) => `Dalle ${time}`,
    toAccept: 'da accettare',
    you: '(tu)',
    dayButton: 'Vedi il giorno',
    visitsTitle: 'Visite di Floral Care di oggi',
    visitsEmpty: 'Oggi non ci sono visite.',
    visits: (n) => (n === 1 ? '1 visita' : `${n} visite`),
    visitsMine: (n) => (n === 1 ? '1 tua' : `${n} tue`),
    unassigned: 'non assegnata',
    agendaButton: 'Vedi l’agenda',
    tomorrow: (parts) => `Domani: ${parts.join(' · ')}.`,
    tomorrowEmpty: 'Domani: niente per ora.',
    occasionsTitle: 'Date speciali dei tuoi clienti',
    today: 'Oggi',
    tomorrowDay: 'Domani',
    inDays: (days, day) => `Fra ${days} giorni, ${day}`,
    occasion: { BIRTHDAY: 'Compleanno', ANNIVERSARY: 'Anniversario', CUSTOM: 'Data speciale' },
    more: (n) => `e altri ${n}`,
    reason: (shop) => `Ricevi questo riassunto perché è acceso in «Le mie notifiche» di ${shop}.`,
    settings: 'Cambia le mie notifiche',
    off: 'Non voglio più questo riassunto',
  },
  'en-US': {
    subject: (day, shop) => `Summary for ${day} · ${shop}`,
    title: (day) => `Your summary for ${day}`,
    greeting: (name) => (name ? `Hi ${name},` : 'Hi,'),
    ordersTitle: 'Today’s orders',
    ordersEmpty: 'No orders to deliver or pick up today.',
    orders: (n) => (n === 1 ? '1 order' : `${n} orders`),
    deliveries: (n) => (n === 1 ? '1 delivery' : `${n} deliveries`),
    pickups: (n) => (n === 1 ? '1 pickup' : `${n} pickups`),
    pending: (n) => `${n} to accept`,
    ordersMine: (n) => `${n} assigned to you`,
    mode: { DELIVERY: 'Delivery', PICKUP: 'Pickup' },
    anyTime: 'Any time',
    from: (time) => `From ${time}`,
    toAccept: 'to accept',
    you: '(you)',
    dayButton: 'See the day',
    visitsTitle: 'Today’s Floral Care visits',
    visitsEmpty: 'No visits today.',
    visits: (n) => (n === 1 ? '1 visit' : `${n} visits`),
    visitsMine: (n) => `${n} yours`,
    unassigned: 'unassigned',
    agendaButton: 'See the agenda',
    tomorrow: (parts) => `Tomorrow: ${parts.join(' · ')}.`,
    tomorrowEmpty: 'Tomorrow: nothing yet.',
    occasionsTitle: 'Your customers’ special dates',
    today: 'Today',
    tomorrowDay: 'Tomorrow',
    inDays: (days, day) => `In ${days} days, ${day}`,
    occasion: { BIRTHDAY: 'Birthday', ANNIVERSARY: 'Anniversary', CUSTOM: 'Special date' },
    more: (n) => `and ${n} more`,
    reason: (shop) => `You get this summary because it’s on in “My notifications” at ${shop}.`,
    settings: 'Change my notifications',
    off: 'Stop this summary',
  },
};

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** «jueves, 3 de diciembre» / «giovedì 3 dicembre» / «Thursday, December 3». */
function dayLabel(locale: SupportedLocale, date: CalendarDate): string {
  return new Intl.DateTimeFormat(locale, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(date.year, date.month - 1, date.day, 12)));
}

function timeRange(copy: DailySummaryCopy, start: number | null, end: number | null): string {
  if (start !== null && end !== null) return `${formatTimeOfDay(start)}–${formatTimeOfDay(end)}`;
  if (start !== null) return copy.from(formatTimeOfDay(start));
  return copy.anyTime;
}

function occasionWhen(
  copy: DailySummaryCopy,
  locale: SupportedLocale,
  today: CalendarDate,
  daysUntil: number,
): string {
  if (daysUntil <= 0) return copy.today;
  if (daysUntil === 1) return copy.tomorrowDay;
  return copy.inDays(daysUntil, dayLabel(locale, addDays(today, daysUntil)));
}

function occasionLine(
  copy: DailySummaryCopy,
  locale: SupportedLocale,
  today: CalendarDate,
  row: DailySummaryOccasionRow,
): string {
  const what =
    row.type === 'CUSTOM' ? row.label?.trim() || copy.occasion.CUSTOM : copy.occasion[row.type];
  const person = row.personName?.trim();
  const label = person ? `${what} (${person})` : what;
  return `${occasionWhen(copy, locale, today, row.daysUntil)} · ${label} · ${row.customerName}`;
}

interface Section {
  readonly title: string;
  /** La riga dei conti sotto il titolo (o il testo del giorno vuoto). */
  readonly lead: string;
  readonly rows: readonly string[];
  readonly more: string | null;
  readonly button: { readonly label: string; readonly url: string } | null;
}

function sectionsOf(input: DailySummaryEmailInput, copy: DailySummaryCopy): Section[] {
  const { summary } = input;
  const sections: Section[] = [];
  if (summary.orders) {
    const orders = summary.orders;
    const lead =
      orders.total === 0
        ? copy.ordersEmpty
        : [
            copy.orders(orders.total),
            orders.deliveries > 0 ? copy.deliveries(orders.deliveries) : null,
            orders.pickups > 0 ? copy.pickups(orders.pickups) : null,
            orders.pending > 0 ? copy.pending(orders.pending) : null,
            orders.mine > 0 ? copy.ordersMine(orders.mine) : null,
          ]
            .filter((part): part is string => part !== null)
            .join(' · ');
    sections.push({
      title: copy.ordersTitle,
      lead,
      rows: orders.rows.map((row) =>
        [
          row.numberLabel,
          timeRange(copy, row.windowStartMinutes, row.windowEndMinutes),
          copy.mode[row.mode],
          row.zone,
          row.pendingAcceptance ? copy.toAccept : null,
        ]
          .filter((part): part is string => Boolean(part))
          .join(' · ')
          .concat(row.mine ? ` ${copy.you}` : ''),
      ),
      more: orders.total > orders.rows.length ? copy.more(orders.total - orders.rows.length) : null,
      button: orders.total > 0 ? { label: copy.dayButton, url: input.links.day } : null,
    });
  }
  if (summary.visits) {
    const visits = summary.visits;
    const lead =
      visits.total === 0
        ? copy.visitsEmpty
        : [copy.visits(visits.total), visits.mine > 0 ? copy.visitsMine(visits.mine) : null]
            .filter((part): part is string => part !== null)
            .join(' · ');
    sections.push({
      title: copy.visitsTitle,
      lead,
      rows: visits.rows.map((row) =>
        [
          timeRange(copy, row.startMinutes, row.endMinutes),
          row.customerName,
          row.assigneeName ?? copy.unassigned,
        ]
          .join(' · ')
          .concat(row.mine ? ` ${copy.you}` : ''),
      ),
      more: visits.total > visits.rows.length ? copy.more(visits.total - visits.rows.length) : null,
      button: visits.total > 0 ? { label: copy.agendaButton, url: input.links.agenda } : null,
    });
  }
  if (summary.occasions && summary.occasions.total > 0) {
    const occasions = summary.occasions;
    sections.push({
      title: copy.occasionsTitle,
      lead: '',
      rows: occasions.rows.map((row) => occasionLine(copy, input.locale, input.today, row)),
      more:
        occasions.total > occasions.rows.length
          ? copy.more(occasions.total - occasions.rows.length)
          : null,
      button: null,
    });
  }
  return sections;
}

function tomorrowLine(summary: DailySummary, copy: DailySummaryCopy): string {
  const { tomorrow } = summary;
  const parts = [
    tomorrow.deliveries ? copy.deliveries(tomorrow.deliveries) : null,
    tomorrow.pickups ? copy.pickups(tomorrow.pickups) : null,
    tomorrow.visits ? copy.visits(tomorrow.visits) : null,
  ].filter((part): part is string => part !== null);
  return parts.length > 0 ? copy.tomorrow(parts) : copy.tomorrowEmpty;
}

/** Se il ruolo di chi legge non vede né ordini né visite, la riga di domani non c'è. */
function showsTomorrow(summary: DailySummary): boolean {
  return summary.tomorrow.deliveries !== null || summary.tomorrow.visits !== null;
}

export function dailySummaryEmail(input: DailySummaryEmailInput): EmailMessage {
  const copy = COPY[input.locale];
  const day = dayLabel(input.locale, input.today);
  const sections = sectionsOf(input, copy);
  const tomorrow = showsTomorrow(input.summary) ? tomorrowLine(input.summary, copy) : null;
  const reason = copy.reason(input.shopName);

  const text = [
    copy.greeting(input.name.trim()),
    '',
    copy.title(day),
    ...sections.flatMap((section) => [
      '',
      section.title.toLocaleUpperCase(input.locale),
      ...(section.lead ? [section.lead] : []),
      ...section.rows.map((row) => `- ${row}`),
      ...(section.more ? [section.more] : []),
      ...(section.button ? [`${section.button.label}: ${section.button.url}`] : []),
    ]),
    ...(tomorrow ? ['', tomorrow] : []),
    '',
    '—',
    reason,
    `${copy.settings}: ${input.links.notifications}`,
    `${copy.off}: ${input.links.offPage}`,
  ].join('\n');

  const sectionHtml = sections
    .map(
      (
        section,
      ) => `<h2 style="margin:24px 0 8px;font-size:17px;color:#1f2a22">${escapeHtml(section.title)}</h2>
${section.lead ? `<p style="margin:0 0 8px;line-height:1.6;color:#2f3b33">${escapeHtml(section.lead)}</p>` : ''}
${
  section.rows.length > 0
    ? `<ul style="margin:0 0 8px;padding-left:20px;line-height:1.6;color:#2f3b33">${section.rows
        .map((row) => `<li>${escapeHtml(row)}</li>`)
        .join('')}</ul>`
    : ''
}
${section.more ? `<p style="margin:0 0 8px;color:#5b665e">${escapeHtml(section.more)}</p>` : ''}
${
  section.button
    ? `<p style="margin:12px 0 8px"><a href="${escapeHtml(section.button.url)}" style="display:inline-block;background:#3f6b4f;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:10px;font-weight:600">${escapeHtml(section.button.label)}</a></p>`
    : ''
}`,
    )
    .join('\n');

  const html = `<!doctype html><html lang="${input.locale}"><body style="margin:0;padding:16px 12px;background:#f6f4ef;font-family:Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px">
<tr><td style="padding:28px 24px">
<p style="margin:0 0 16px;font-size:14px;letter-spacing:.08em;text-transform:uppercase;color:#3f6b4f">${escapeHtml(input.shopName)}</p>
<h1 style="margin:0 0 16px;font-size:22px;color:#1f2a22">${escapeHtml(copy.title(day))}</h1>
<p style="margin:0 0 8px;line-height:1.6;color:#2f3b33">${escapeHtml(copy.greeting(input.name.trim()))}</p>
${sectionHtml}
${tomorrow ? `<p style="margin:24px 0 0;line-height:1.6;color:#2f3b33;font-weight:600">${escapeHtml(tomorrow)}</p>` : ''}
<hr style="margin:24px 0;border:none;border-top:1px solid #e6e2d8">
<p style="margin:0 0 8px;font-size:12px;color:#8a918b">${escapeHtml(reason)}</p>
<p style="margin:0 0 4px;font-size:12px"><a href="${escapeHtml(input.links.notifications)}" style="color:#8a918b">${escapeHtml(copy.settings)}</a></p>
<p style="margin:0;font-size:12px"><a href="${escapeHtml(input.links.offPage)}" style="color:#8a918b">${escapeHtml(copy.off)}</a></p>
</td></tr></table></body></html>`;

  return {
    to: input.to,
    category: 'daily_summary',
    subject: copy.subject(day, input.shopName),
    text,
    html,
    headers: {
      'List-Unsubscribe': `<${input.links.offOneClick}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
