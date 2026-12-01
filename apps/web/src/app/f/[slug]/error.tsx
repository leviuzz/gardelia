'use client';

import { useParams } from 'next/navigation';
import { ErrorState } from '@/components/common/error-state';
import { publicStoreRoutes } from '@/lib/routes';

/**
 * Errore in una pagina della vetrina: le pagine della vetrina disegnano da sole la loro
 * intestazione, quindi qui si torna alla vetrina della stessa fioreria (non alla home di tutti).
 */
export default function StorefrontError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { slug } = useParams<{ slug: string }>();
  return (
    <main className="mx-auto flex min-h-[70dvh] w-full max-w-md flex-col justify-center px-4">
      <ErrorState
        error={error}
        reset={reset}
        homeHref={publicStoreRoutes(slug).home}
        body="errorBody"
      />
    </main>
  );
}
