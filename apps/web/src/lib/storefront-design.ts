/**
 * Il disegno di «Diseña tu ramo» nel browser (M9-1, ADR-092): lo stesso cookie che legge il server
 * (`gardelia_design`, percorso `/f/<slug>`, 30 giorni). Solo ID, quantità e colori: prezzi,
 * disponibilità e regole li rifà sempre il server. Le funzioni che toccano `document` sono solo per
 * i componenti client; `designVersion` vale ovunque.
 */
import {
  STOREFRONT_DESIGN_COOKIE,
  STOREFRONT_DESIGN_DAYS,
  parseDesign,
  serializeDesign,
  type StoreDesign,
} from '@floral/domain';
import { publicStoreRoutes } from './routes';

/** Il valore del cookie del disegno così com'è (decodificato), '' se non c'è. */
export function readDesignCookieValue(): string {
  const prefix = `${STOREFRONT_DESIGN_COOKIE}=`;
  const entry = document.cookie.split('; ').find((part) => part.startsWith(prefix));
  const raw = entry?.slice(prefix.length) ?? '';
  // Il server può scrivere il valore codificato (`%7E`): si legge decodificato.
  try {
    return decodeURIComponent(raw);
  } catch {
    return raw;
  }
}

export function readDesignInBrowser(): StoreDesign {
  return parseDesign(readDesignCookieValue());
}

/** Scrive (o cancella, se vuoto) il disegno della fioreria. */
export function writeDesignInBrowser(slug: string, design: StoreDesign): void {
  const value = serializeDesign(design);
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  const maxAge = value ? STOREFRONT_DESIGN_DAYS * 24 * 60 * 60 : 0;
  document.cookie = `${STOREFRONT_DESIGN_COOKIE}=${value}; Path=${publicStoreRoutes(slug).home}; Max-Age=${maxAge}; SameSite=Lax${secure}`;
}

/**
 * Una firma corta delle righe del disegno (FNV-1a), per l'indirizzo del boceto: cambia quando
 * cambia il ramo, così il browser non mostra un boceto vecchio. Non è un segreto.
 */
export function designVersion(design: StoreDesign): string {
  const text = serializeDesign({ bouquets: 1, lines: design.lines });
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36);
}
