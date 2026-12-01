'use client';

import { ErrorState } from '@/components/common/error-state';
import { buyerRoutes } from '@/lib/routes';

/** Errore nelle pagine d'accesso: dentro il loro layout, con il logo e la lingua. */
export default function AuthError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorState error={error} reset={reset} homeHref={buyerRoutes.home} body="errorBody" />;
}
