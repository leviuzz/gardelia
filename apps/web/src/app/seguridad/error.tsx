'use client';

import { ErrorState } from '@/components/common/error-state';
import { securityRoutes } from '@/lib/routes';

/** Errore nella sicurezza del conto: dentro il suo layout, con il logo e la lingua. */
export default function SecurityError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return (
    <ErrorState error={error} reset={reset} homeHref={securityRoutes.home()} body="errorBody" />
  );
}
