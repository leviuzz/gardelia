'use client';

import { TriangleExclamationPoint } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { startTransition, useEffect } from 'react';
import { StaleVersionNotice } from '@/components/common/stale-version-notice';
import { Button } from '@/components/ui/button';
import { reportClientError } from '@/lib/report-client-error';
import { isStaleVersionError } from '@/lib/stale-version';

/**
 * Il contenuto di una pagina d'errore (ADR-101). Ogni area ha il suo `error.tsx` DENTRO il proprio
 * layout, così intestazione, menu e navigazione restano e chi usa l'app può spostarsi altrove. Il
 * riferimento (digest) è lo stesso registrato nei log del server con l'ID della richiesta.
 */
export function ErrorState({
  error,
  reset,
  homeHref,
  body,
}: {
  readonly error: Error & { digest?: string };
  readonly reset: () => void;
  /** Dove porta «Ir al inicio»: l'inizio dell'area (la fioreria, il conto, la vetrina…). */
  readonly homeHref: string;
  /** `sectionErrorBody` dice che il menu della fioreria funziona ancora; `errorBody` è generico. */
  readonly body: 'errorBody' | 'sectionErrorBody';
}) {
  const t = useTranslations('errors');
  const router = useRouter();
  // Un errore nato nel browser va su Sentry (con il DSN); quelli del server ci sono già.
  useEffect(() => reportClientError(error), [error]);

  // Pagina aperta prima di un rilascio: non è un guasto, basta ricaricare (il menu resta).
  if (isStaleVersionError(error)) return <StaleVersionNotice />;

  function retry() {
    // Gli errori dei Server Component si risolvono solo chiedendo di nuovo la pagina al server.
    startTransition(() => {
      router.refresh();
      reset();
    });
  }

  return (
    <div
      role="alert"
      className="mx-auto flex max-w-md flex-col items-center gap-4 py-16 text-center"
    >
      <span className="flex size-12 items-center justify-center rounded-2xl bg-danger-soft text-[oklch(0.42_0.16_27)]">
        <TriangleExclamationPoint className="size-6" aria-hidden="true" />
      </span>
      <h1 className="font-display text-2xl font-semibold">{t('errorTitle')}</h1>
      <p className="text-muted-foreground">{t(body)}</p>
      {error.digest ? (
        <p className="font-mono text-xs text-muted-foreground">
          {t('errorReference', { digest: error.digest })}
        </p>
      ) : null}
      <div className="flex flex-wrap justify-center gap-2">
        <Button onClick={retry}>{t('retry')}</Button>
        <Button asChild variant="outline">
          <Link href={homeHref}>{t('goHome')}</Link>
        </Button>
      </div>
    </div>
  );
}
