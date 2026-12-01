import { describe, expect, it } from 'vitest';
import { previewWaiting } from '@/lib/preview-waiting';

/** La pagina del disegno aspetta l'anteprima solo quando può cambiare da sola (ADR-037, ADR-099). */
describe('aspettare l’anteprima con l’IA', () => {
  it('niente da aspettare senza un lavoro in coda o in corso', () => {
    for (const status of [null, undefined, 'SUCCEEDED', 'FAILED'] as const) {
      for (const paused of [false, true]) {
        expect(previewWaiting({ status, stalled: false, paused })).toEqual({
          refresh: false,
          kick: false,
        });
      }
    }
  });

  it('immagini in funzione: si aspetta e si avvia la coda, anche per un lavoro fermo', () => {
    expect(previewWaiting({ status: 'QUEUED', stalled: false, paused: false })).toEqual({
      refresh: true,
      kick: true,
    });
    expect(previewWaiting({ status: 'RUNNING', stalled: false, paused: false })).toEqual({
      refresh: true,
      kick: true,
    });
    expect(previewWaiting({ status: 'RUNNING', stalled: true, paused: false })).toEqual({
      refresh: true,
      kick: true,
    });
  });

  it('immagini in pausa: nessun avvio; si aspetta solo un lavoro davvero in corso', () => {
    expect(previewWaiting({ status: 'RUNNING', stalled: false, paused: true })).toEqual({
      refresh: true,
      kick: false,
    });
    // In coda o fermo: ripartono solo alla ripresa, niente ricariche ogni 2 secondi.
    expect(previewWaiting({ status: 'QUEUED', stalled: false, paused: true })).toEqual({
      refresh: false,
      kick: false,
    });
    expect(previewWaiting({ status: 'RUNNING', stalled: true, paused: true })).toEqual({
      refresh: false,
      kick: false,
    });
  });
});
