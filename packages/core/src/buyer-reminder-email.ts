/**
 * Il promemoria di una data speciale di chi compra (M8-1, ADR-094): l'email è di Gardelia, non di
 * una fioreria, ed è in es-MX come le altre email della piattaforma (il mercato della V1). Dice la
 * data, porta a «Pedir en {florería}» (la fioreria dell'ordine da cui è nata la data, se prende
 * ancora ordini online) o a «Buscar florerías», a «Mis fechas especiales» e al «no» con un clic.
 * Mai dati di una fioreria oltre al nome. Testo semplice + HTML minimale con stili inline; tutti i
 * valori dinamici passano dall'escape HTML.
 */
import { BRAND, type CalendarDate, type OccasionType } from '@floral/domain';
import type { EmailMessage } from './mailer';

const LOCALE = 'es-MX';

export interface BuyerReminderEmailInput {
  readonly to: string;
  readonly name: string;
  readonly occasion: {
    readonly type: OccasionType;
    readonly label: string | null;
    readonly personName: string | null;
  };
  /** Il giorno della data e quanti giorni mancano (0 = oggi). */
  readonly date: CalendarDate;
  readonly daysUntil: number;
  /** «Pedir en {florería}»: la vetrina della fioreria dell'ordine, se prende ordini online. */
  readonly shop: { readonly name: string; readonly url: string } | null;
  /** «Buscar florerías» (senza la fioreria). */
  readonly searchUrl: string;
  /** «Ver mis fechas». */
  readonly datesUrl: string;
  /** Pagina per spegnere il promemoria di questa data e indirizzo per farlo con un clic (RFC 8058). */
  readonly offUrl: string;
  readonly oneClickOffUrl: string;
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** «el cumpleaños de Mamá», «tu aniversario», «Día de las madres». */
export function buyerOccasionPhrase(occasion: BuyerReminderEmailInput['occasion']): string {
  const who = occasion.personName?.trim() || null;
  if (occasion.type === 'BIRTHDAY') return who ? `el cumpleaños de ${who}` : 'un cumpleaños';
  if (occasion.type === 'ANNIVERSARY') return who ? `el aniversario de ${who}` : 'tu aniversario';
  const label = occasion.label?.trim();
  if (!label) return 'tu fecha especial';
  return who ? `«${label}» de ${who}` : `«${label}»`;
}

function dayLabel(date: CalendarDate): string {
  return new Intl.DateTimeFormat(LOCALE, {
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(date.year, date.month - 1, date.day)));
}

function introOf(phrase: string, daysUntil: number, day: string): string {
  if (daysUntil <= 0) return `Hoy, ${day}, es ${phrase}.`;
  if (daysUntil === 1) return `Mañana, ${day}, es ${phrase}.`;
  return `Se acerca ${phrase}: es el ${day} (faltan ${daysUntil} días).`;
}

function subjectOf(phrase: string, daysUntil: number): string {
  if (daysUntil <= 0) return `Hoy es ${phrase}`;
  if (daysUntil === 1) return `Mañana es ${phrase}`;
  return `Se acerca ${phrase}: faltan ${daysUntil} días`;
}

export function buyerOccasionReminderEmail(input: BuyerReminderEmailInput): EmailMessage {
  const phrase = buyerOccasionPhrase(input.occasion);
  const day = dayLabel(input.date);
  const intro = introOf(phrase, input.daysUntil, day);
  const offer = input.shop
    ? `¿Quieres mandar flores? Puedes pedirlas en línea a ${input.shop.name}.`
    : '¿Quieres mandar flores? Busca una florería cerca de quien las recibe y pide en línea.';
  const action = input.shop
    ? { label: `Pedir en ${input.shop.name}`, url: input.shop.url }
    : { label: 'Buscar florerías', url: input.searchUrl };
  const reason = `Recibes este recordatorio porque lo activaste en «Mis fechas especiales» de ${BRAND.productName}.`;
  const text = [
    `Hola, ${input.name}:`,
    '',
    intro,
    offer,
    '',
    `${action.label}: ${action.url}`,
    `Ver mis fechas: ${input.datesUrl}`,
    '',
    reason,
    `Ya no quiero este recordatorio: ${input.offUrl}`,
  ].join('\n');
  const html = `<!doctype html><html lang="es-MX"><body style="margin:0;padding:16px 12px;background:#f6f4ef;font-family:Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;margin:0 auto;background:#ffffff;border-radius:16px">
<tr><td style="padding:28px 24px">
<p style="margin:0 0 24px;font-size:14px;letter-spacing:.08em;text-transform:uppercase;color:#3f6b4f">${escapeHtml(BRAND.productName)}</p>
<h1 style="margin:0 0 16px;font-size:22px;color:#1f2a22">${escapeHtml(subjectOf(phrase, input.daysUntil))}</h1>
<p style="margin:0 0 16px;line-height:1.6;color:#2f3b33">Hola, ${escapeHtml(input.name)}:</p>
<p style="margin:0 0 16px;line-height:1.6;color:#2f3b33">${escapeHtml(intro)}</p>
<p style="margin:0 0 16px;line-height:1.6;color:#2f3b33">${escapeHtml(offer)}</p>
<p style="margin:24px 0"><a href="${escapeHtml(action.url)}" style="display:inline-block;background:#3f6b4f;color:#ffffff;text-decoration:none;padding:12px 20px;border-radius:10px;font-weight:600">${escapeHtml(action.label)}</a></p>
<p style="margin:0 0 24px;font-size:14px"><a href="${escapeHtml(input.datesUrl)}" style="color:#3f6b4f">Ver mis fechas</a></p>
<p style="margin:0 0 8px;font-size:12px;color:#8a918b">${escapeHtml(reason)}</p>
<p style="margin:0;font-size:12px"><a href="${escapeHtml(input.offUrl)}" style="color:#8a918b">Ya no quiero este recordatorio</a></p>
</td></tr></table></body></html>`;
  return {
    to: input.to,
    category: 'buyer_occasion_reminder',
    subject: subjectOf(phrase, input.daysUntil),
    text,
    html,
    headers: {
      'List-Unsubscribe': `<${input.oneClickOffUrl}>`,
      'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
    },
  };
}
