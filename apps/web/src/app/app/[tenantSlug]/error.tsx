'use client';

import { useParams } from 'next/navigation';
import { ErrorState } from '@/components/common/error-state';
import { tenantRoutes } from '@/lib/routes';

/**
 * Errore in una pagina della fioreria: il confine è DENTRO il layout, quindi menu, selettore della
 * fioreria e navigazione restano e l'utente può spostarsi altrove.
 */
export default function TenantError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const { tenantSlug } = useParams<{ tenantSlug: string }>();
  return (
    <ErrorState
      error={error}
      reset={reset}
      homeHref={tenantRoutes(tenantSlug).home}
      body="sectionErrorBody"
    />
  );
}
