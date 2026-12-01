/**
 * Quando un clic porta a un'altra pagina dell'app (ADR-101): lo usa la barra di avanzamento in
 * alto (`NavigationProgress`). Regola pura, provata in `test/navigation-click.test.ts`.
 *
 * Non contano: il tasto centrale o un tasto speciale (nuova scheda o finestra), un link in un'altra
 * scheda, un file da scaricare, un altro sito, `mailto:` e `tel:`, la stessa pagina (anche con un'
 * ancora `#`, come «Saltar al contenido»): lì nessuna pagina nuova arriva dal server.
 */
export interface NavigationClick {
  readonly button: number;
  readonly metaKey: boolean;
  readonly ctrlKey: boolean;
  readonly shiftKey: boolean;
  readonly altKey: boolean;
  readonly defaultPrevented: boolean;
}

export interface NavigationAnchor {
  /** L'indirizzo del link (anche relativo). */
  readonly href: string;
  /** L'attributo `target` ('' se manca). */
  readonly target: string;
  /** Il link ha l'attributo `download`. */
  readonly download: boolean;
}

export function isPageNavigationClick(
  click: NavigationClick,
  anchor: NavigationAnchor,
  currentHref: string,
): boolean {
  if (click.defaultPrevented || click.button !== 0) return false;
  if (click.metaKey || click.ctrlKey || click.shiftKey || click.altKey) return false;
  if (anchor.download) return false;
  if (anchor.target !== '' && anchor.target !== '_self') return false;
  let next: URL;
  let current: URL;
  try {
    current = new URL(currentHref);
    next = new URL(anchor.href, current);
  } catch {
    return false;
  }
  if (next.protocol !== 'http:' && next.protocol !== 'https:') return false;
  if (next.origin !== current.origin) return false;
  return next.pathname !== current.pathname || next.search !== current.search;
}

/**
 * Chiama `listener` ogni volta che il router di Next scrive nella cronologia una pagina arrivata
 * (lo stato con `__NA`: lo fa a ogni navigazione che finisce, anche quando l'indirizzo resta lo
 * stesso, per esempio un `redirect()` del server alla pagina da cui si è partiti). Così la barra di
 * avanzamento sparisce anche lì, non solo quando cambia l'indirizzo (ADR-101). Le scritture di
 * altri (senza `__NA`) non contano. Restituisce la funzione che smette di ascoltare.
 */
export function onRouterHistoryWrite(listener: () => void): () => void {
  const { history } = window;
  const push = history.pushState;
  const replace = history.replaceState;
  let listening = true;
  const wrap = (original: History['pushState']): History['pushState'] =>
    function (this: History, data, unused, url) {
      original.call(this, data, unused, url);
      const state = data as { readonly __NA?: unknown } | null | undefined;
      if (listening && state?.__NA === true) listener();
    };
  const ownPush = wrap(push);
  const ownReplace = wrap(replace);
  history.pushState = ownPush;
  history.replaceState = ownReplace;
  return () => {
    listening = false;
    // Si rimette l'originale solo se nessun altro (Next) ci ha messo sopra la sua funzione.
    if (history.pushState === ownPush) history.pushState = push;
    if (history.replaceState === ownReplace) history.replaceState = replace;
  };
}
