/**
 * Un tetto di richieste per chiave (di solito la persona) in una finestra di tempo, nel processo:
 * sulle funzioni di Vercel vale per istanza. Ferma chi ripete di continuo una richiesta che costa
 * (Google Places, il boceto di «Diseña tu ramo»); non è la protezione dei costi vera.
 */
export function requestWindow(options: {
  readonly windowMs: number;
  readonly max: number;
}): (key: string, now?: number) => boolean {
  const hits = new Map<string, number[]>();
  return (key, now = Date.now()) => {
    const recent = (hits.get(key) ?? []).filter((time) => now - time < options.windowMs);
    if (recent.length >= options.max) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    // Pulizia leggera: il dizionario non cresce senza limite.
    if (hits.size > 5000) {
      for (const [other, times] of hits) {
        if (times.every((time) => now - time >= options.windowMs)) hits.delete(other);
      }
    }
    return true;
  };
}
