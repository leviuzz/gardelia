import type * as React from 'react';
import { cn } from '@/lib/utils';

/** L'id della zona principale: ci porta «Saltar al contenido» del layout principale (ADR-101). */
export const MAIN_CONTENT_ID = 'contenido';

/**
 * La zona principale di ogni pagina (ADR-101), al posto di `<main>`: con l'id del link «Saltar al
 * contenido» e `tabIndex={-1}`, così il fuoco ci arriva davvero e il lettore di schermo riparte da
 * lì. Niente contorno del fuoco: la zona non è un comando. Una sola per pagina:
 * `test/conventions.test.ts` vieta `<main>` scritto a mano ed `e2e/a11y.spec.ts` ne conta una in
 * ogni pagina che controlla.
 */
export function Main({ className, ...props }: React.ComponentProps<'main'>) {
  return (
    <main
      id={MAIN_CONTENT_ID}
      tabIndex={-1}
      className={cn('focus:outline-none', className)}
      {...props}
    />
  );
}
