'use client';

import { ErrorState } from '@/components/common/error-state';
import { buyerRoutes } from '@/lib/routes';
import { Main } from '@/components/common/main';

/**
 * Errore di una pagina senza un'area sua (home, ricerca, link pubblici): nessun dettaglio tecnico,
 * il «Referencia» correla con i log del server. Le aree con un layout hanno il loro `error.tsx`.
 */
export default function ErrorPage({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <Main className="mx-auto flex min-h-[70dvh] max-w-md flex-col justify-center px-4">
      <ErrorState error={error} reset={reset} homeHref={buyerRoutes.home} body="errorBody" />
    </Main>
  );
}
