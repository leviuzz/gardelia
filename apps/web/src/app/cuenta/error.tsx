'use client';

import { ErrorState } from '@/components/common/error-state';
import { accountRoutes } from '@/lib/routes';

/** Errore in «Mi cuenta»: dentro il layout del conto, che resta con il logo e la lingua. */
export default function AccountError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorState error={error} reset={reset} homeHref={accountRoutes.home} body="errorBody" />;
}
