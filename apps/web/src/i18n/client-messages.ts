import type { AbstractIntlMessages } from 'next-intl';
import CLIENT_MESSAGES from './client-messages.json';

/**
 * I testi che arrivano al browser, zona per zona (rifinitura R3, ADR-101). Ogni zona con il suo
 * `NextIntlClientProvider` (il layout principale con le pagine senza un'area, la fioreria, «Mi
 * cuenta», il pannello, l'accesso, la sicurezza, la vetrina) manda solo i percorsi che usano i suoi
 * componenti del browser, invece di tutto il catalogo dei testi.
 *
 * Gli elenchi stanno in `client-messages.json`, scritto da `scripts/client-messages.mjs` leggendo il
 * codice (`pnpm --filter @floral/web i18n:client`); `test/client-messages.test.ts` fallisce se un
 * componente del browser usa un testo che la sua zona non manda.
 */
export type ClientMessageArea = keyof typeof CLIENT_MESSAGES;

/** I testi come arrivano dai file JSON: oggetti annidati, stringhe e qualche elenco (`t.raw`). */
type MessageTree = { readonly [key: string]: unknown };

const isTree = (value: unknown): value is MessageTree =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/** Solo i percorsi indicati (`care.visitWork`, `common`…), con la stessa forma dei testi. */
export function pickMessagePaths(
  messages: MessageTree,
  paths: readonly string[],
): AbstractIntlMessages {
  const picked: Record<string, unknown> = {};
  // Prima i percorsi corti: un namespace intero copre i suoi pezzi.
  for (const path of [...paths].sort((a, b) => a.length - b.length)) {
    const parts = path.split('.');
    let source: unknown = messages;
    let target = picked;
    for (const [index, part] of parts.entries()) {
      if (!isTree(source) || !(part in source)) break;
      const value = source[part];
      if (index === parts.length - 1 || !isTree(value)) {
        target[part] = value;
        break;
      }
      const existing = target[part];
      if (existing === value) break; // già intero
      if (!isTree(existing)) target[part] = {};
      target = target[part] as Record<string, unknown>;
      source = value;
    }
  }
  return picked as AbstractIntlMessages;
}

export function pickClientMessages(
  messages: MessageTree,
  area: ClientMessageArea,
): AbstractIntlMessages {
  return pickMessagePaths(messages, CLIENT_MESSAGES[area]);
}
