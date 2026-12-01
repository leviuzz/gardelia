'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect, useState } from 'react';
import { isPageNavigationClick, onRouterHistoryWrite } from '@/lib/navigation-click';

/** Dopo quanto compare la barra: una pagina che arriva subito non la fa lampeggiare. */
const SHOW_AFTER_MS = 150;
/** Dopo quanto sparisce comunque se non arriva nessuna pagina (un clic che non ha portato altrove). */
const GIVE_UP_AFTER_MS = 15_000;

type Phase = 'idle' | 'waiting' | 'shown';

/**
 * La barra sottile in alto mentre la pagina nuova arriva dal server (ADR-101); per i lettori di
 * schermo «Cargando…». Le pagine sono tutte dinamiche: senza un segno, dopo un clic non cambia niente
 * finché il server non ha finito.
 *
 * Niente `loading.tsx`: un confine di caricamento fa partire la risposta prima della pagina, e un
 * `notFound()` della pagina risponderebbe 200 invece di 404 (CLAUDE.md §4.7). La barra non tocca le
 * risposte: segue i clic sui link e sparisce quando cambia l'indirizzo, o quando il router scrive
 * la pagina arrivata nella cronologia (anche con lo stesso indirizzo: un `redirect()` del server alla
 * pagina da cui si è partiti).
 */
export function NavigationProgress() {
  const t = useTranslations('common');
  const here = `${usePathname()}?${useSearchParams().toString()}`;
  const [phase, setPhase] = useState<Phase>('idle');
  const [seen, setSeen] = useState(here);
  if (seen !== here) {
    // L'indirizzo è cambiato: la pagina nuova è arrivata (o si è tornati indietro).
    setSeen(here);
    setPhase('idle');
  }

  useEffect(() => {
    let showTimer: ReturnType<typeof setTimeout> | undefined;
    let giveUpTimer: ReturnType<typeof setTimeout> | undefined;
    function clearTimers() {
      clearTimeout(showTimer);
      clearTimeout(giveUpTimer);
    }
    function onClick(event: MouseEvent) {
      const anchor = event.target instanceof Element ? event.target.closest('a[href]') : null;
      if (!(anchor instanceof HTMLAnchorElement)) return;
      const link = {
        href: anchor.href,
        target: anchor.target,
        download: anchor.hasAttribute('download'),
      };
      if (!isPageNavigationClick(event, link, window.location.href)) return;
      clearTimers();
      setPhase('waiting');
      // Solo se si aspetta ancora: la pagina può essere già arrivata.
      showTimer = setTimeout(
        () => setPhase((current) => (current === 'waiting' ? 'shown' : current)),
        SHOW_AFTER_MS,
      );
      giveUpTimer = setTimeout(() => setPhase('idle'), GIVE_UP_AFTER_MS);
    }
    // La scrittura avviene mentre React mette la pagina sullo schermo: lo stato si cambia subito
    // dopo, non dentro quel passaggio.
    const stopHistory = onRouterHistoryWrite(() =>
      queueMicrotask(() => {
        clearTimers();
        setPhase('idle');
      }),
    );
    function onPageShow(event: PageTransitionEvent) {
      // Tornati con «Indietro» a una pagina che il browser aveva tenuto: nessuna attesa in corso.
      if (!event.persisted) return;
      clearTimers();
      setPhase('idle');
    }
    // In cattura: il link di Next annulla il clic (per cambiare pagina senza ricaricare) prima che
    // arrivi al documento.
    document.addEventListener('click', onClick, true);
    window.addEventListener('pageshow', onPageShow);
    return () => {
      clearTimers();
      stopHistory();
      document.removeEventListener('click', onClick, true);
      window.removeEventListener('pageshow', onPageShow);
    };
  }, []);

  const shown = phase === 'shown';
  return (
    <>
      {shown ? (
        <div
          aria-hidden="true"
          className="pointer-events-none fixed inset-x-0 top-0 z-[100] h-0.5 print:hidden"
        >
          <div className="h-full w-full origin-left bg-primary motion-safe:animate-nav-progress motion-reduce:w-1/2" />
        </div>
      ) : null}
      <p role="status" className="sr-only">
        {shown ? t('loading') : null}
      </p>
    </>
  );
}
