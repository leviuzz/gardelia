'use client';

import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { parseDesign, serializeDesign, type StoreDesign } from '@floral/domain';
import { readDesignCookieValue, writeDesignInBrowser } from './storefront-design';

const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  // Tornando alla pagina (indietro, un'altra scheda) il disegno può essere cambiato altrove.
  window.addEventListener('pageshow', listener);
  document.addEventListener('visibilitychange', listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('pageshow', listener);
    document.removeEventListener('visibilitychange', listener);
  };
}

/**
 * Il disegno di «Diseña tu ramo» com'è nel cookie adesso (M9-1, ADR-092) e come cambiarlo. La fonte
 * è sempre il cookie, mai le props della pagina: tornando indietro le props possono essere quelle di
 * prima, e il disegno nuovo non si deve perdere (revisione M9-1). Durante l'idratazione vale quello
 * letto dal server (`serverDesign`), poi quello del browser. Il cookie si scrive solo quando chi
 * compra cambia qualcosa.
 */
export function useStoreDesign(
  slug: string,
  serverDesign: StoreDesign,
): readonly [StoreDesign, (next: StoreDesign) => void] {
  const serverValue = serializeDesign(serverDesign);
  const value = useSyncExternalStore(subscribe, readDesignCookieValue, () => serverValue);
  const design = useMemo(() => parseDesign(value), [value]);
  const save = useCallback(
    (next: StoreDesign) => {
      writeDesignInBrowser(slug, next);
      for (const listener of listeners) listener();
    },
    [slug],
  );
  return [design, save] as const;
}
