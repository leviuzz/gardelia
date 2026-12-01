/**
 * Cosa fa una pagina che aspetta l'anteprima con l'IA di un disegno (ADR-037, ADR-099): si ricarica
 * ogni 2 secondi finché lo stato cambia (`refresh`) e avvia la coda dei lavori (`kick`, su Vercel un
 * lavoro rimasto indietro riparte così). Pura: la usano la pagina del disegno (server) e il pannello
 * dell'anteprima (browser).
 *
 * - Nessun lavoro in coda o in corso: niente da aspettare.
 * - Immagini in funzione: si aspetta e si avvia la coda, anche un lavoro «fermo» (la funzione che lo
 *   faceva si è interrotta: la coda lo riprende).
 * - Immagini in pausa: la coda non prende niente, quindi nessun avvio; si aspetta solo un lavoro
 *   davvero in corso (che finisce da solo), non uno in coda né uno fermo, che ripartono solo alla
 *   ripresa.
 */
export function previewWaiting(input: {
  readonly status: 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED' | null | undefined;
  /** In corso col lease scaduto (`AiPreviewDto.stalled`). */
  readonly stalled: boolean;
  /** Immagini con l'IA in pausa (pannello della piattaforma). */
  readonly paused: boolean;
}): { readonly refresh: boolean; readonly kick: boolean } {
  const inProgress = input.status === 'QUEUED' || input.status === 'RUNNING';
  if (!inProgress) return { refresh: false, kick: false };
  if (!input.paused) return { refresh: true, kick: true };
  return { refresh: input.status === 'RUNNING' && !input.stalled, kick: false };
}
