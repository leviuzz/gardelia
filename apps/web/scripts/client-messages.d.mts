/** Tipi di `client-messages.mjs` (script Node in JavaScript, usato anche dai test). */

export interface ClientMessagesAnalysis {
  /** Per ogni zona i percorsi dei testi usati dai suoi componenti del browser, in ordine. */
  readonly areas: Record<string, string[]>;
  /** Cose che lo script non sa seguire (namespace non scritti, `useMessages()`, testi mancanti). */
  readonly problems: string[];
}

export function analyzeClientMessages(webDir: string): ClientMessagesAnalysis;

export function compactPaths(paths: Iterable<string>): string[];

export function hasWrittenNamespace(arg: string): boolean;
