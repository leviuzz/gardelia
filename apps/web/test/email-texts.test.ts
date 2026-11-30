import { describe, expect, it } from 'vitest';
import { namespacedKey } from '@/lib/actions';
import es from '../messages/es-MX.json';
import en from '../messages/en-US.json';
import it_ from '../messages/it-IT.json';

/**
 * ADR-096 «Email e promemoria»: ogni codice d'errore nuovo del preventivo per email trova il suo
 * testo nelle tre lingue (con la regola di `actionError`), e così i testi della pagina «Le mie
 * notifiche» e del link per spegnere il riassunto del giorno.
 */
function has(messages: unknown, path: string): boolean {
  let node: unknown = messages;
  for (const segment of path.split('.')) {
    if (typeof node !== 'object' || node === null || !(segment in node)) return false;
    node = (node as Record<string, unknown>)[segment];
  }
  return typeof node === 'string';
}

function resolves(messages: unknown, code: string): boolean {
  const conflict = namespacedKey(code, 'conflict');
  return has(messages, `errors.conflict.${code}`) || (conflict !== null && has(messages, conflict));
}

const CODES = [
  'quote_email_unavailable',
  'quote_email_no_address',
  'quote_email_limit',
  'quote_email_too_soon',
  'quote_email_failed',
  // Revisione del blocco: una bozza con la validità già passata non si invia.
  'quote_valid_until_passed',
];

const KEYS = [
  'quotes.email.markTitle',
  'quotes.email.notify',
  'quotes.email.markedEmailed',
  'quotes.email.markedNotEmailed',
  'quotes.email.send',
  'quotes.email.sendBody',
  'quotes.email.lastSent',
  'quotes.email.again',
  'quotes.email.noAddress',
  'publicLink.quote.weeklyTitle',
  'publicLink.quote.weeklyAccept',
  'nav.notifications',
  'notifications.title',
  'notifications.dailySummary.label',
  'notifications.dailySummary.orders',
  'notifications.dailySummary.visits',
  'notifications.dailySummary.occasions',
  'notifications.dailySummary.demo',
  'notifications.saved',
  'dailySummaryOff.question',
  'dailySummaryOff.confirm',
  'dailySummaryOff.done',
  'dailySummaryOff.invalid',
];

describe('testi del preventivo per email e del riassunto del giorno (ADR-096)', () => {
  for (const [name, messages] of [
    ['es-MX', es],
    ['it-IT', it_],
    ['en-US', en],
  ] as const) {
    it(`${name}: ogni codice d'errore ha il suo testo`, () => {
      expect(CODES.filter((code) => !resolves(messages, code))).toEqual([]);
    });

    it(`${name}: le pagine nuove hanno i loro testi`, () => {
      expect(KEYS.filter((key) => !has(messages, key))).toEqual([]);
    });
  }

  it('le pagine si chiamano come nei messaggi al founder: «Le mie notifiche»', () => {
    expect(it_.nav.notifications).toBe('Le mie notifiche');
    expect(es.nav.notifications).toBe('Mis avisos');
  });
});
