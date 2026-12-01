// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { onRouterHistoryWrite } from '../src/lib/navigation-click';

describe('pagina arrivata: la scrittura del router nella cronologia (barra di avanzamento, ADR-101)', () => {
  const stops: Array<() => void> = [];
  afterEach(() => {
    while (stops.length > 0) stops.pop()?.();
  });

  it('una pagina arrivata conta anche con lo stesso indirizzo; le scritture di altri no', () => {
    const listener = vi.fn();
    stops.push(onRouterHistoryWrite(listener));
    const here = window.location.href;
    // Il router di Next, dopo un redirect alla pagina di partenza: stesso indirizzo, stato `__NA`.
    window.history.replaceState({ __NA: true }, '', here);
    expect(listener).toHaveBeenCalledTimes(1);
    window.history.pushState({ __NA: true }, '', '/altra');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe('/altra');
    // Altri codici (o stati senza `__NA`) non chiudono la barra.
    window.history.replaceState({ other: true }, '', '/altra?x=1');
    window.history.pushState(null, '', '/terza');
    expect(listener).toHaveBeenCalledTimes(2);
    expect(window.location.pathname).toBe('/terza');
  });

  it('smesso di ascoltare, tornano le funzioni di prima; se Next ci ha messo le sue, restano', () => {
    const native = { push: window.history.pushState, replace: window.history.replaceState };
    const listener = vi.fn();
    const stop = onRouterHistoryWrite(listener);
    expect(window.history.pushState).not.toBe(native.push);
    stop();
    expect(window.history.pushState).toBe(native.push);
    expect(window.history.replaceState).toBe(native.replace);
    window.history.replaceState({ __NA: true }, '', window.location.href);
    expect(listener).not.toHaveBeenCalled();

    // Next mette la sua funzione sopra la nostra: alla fine la sua resta, e la nostra tace.
    const later = vi.fn();
    const stopLater = onRouterHistoryWrite(later);
    const ours = window.history.replaceState;
    const nextPatch: History['replaceState'] = function (this: History, data, unused, url) {
      ours.call(this, data, unused, url);
    };
    window.history.replaceState = nextPatch;
    stopLater();
    expect(window.history.replaceState).toBe(nextPatch);
    window.history.replaceState({ __NA: true }, '', window.location.href);
    expect(later).not.toHaveBeenCalled();
    window.history.replaceState = native.replace;
    window.history.pushState = native.push;
  });
});
