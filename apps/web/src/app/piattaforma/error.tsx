'use client';

import { ErrorState } from '@/components/common/error-state';
import { platformRoutes } from '@/lib/routes';

/** Errore nel pannello della piattaforma: dentro il suo layout, con le schede. */
export default function PlatformError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  return <ErrorState error={error} reset={reset} homeHref={platformRoutes.home} body="errorBody" />;
}
