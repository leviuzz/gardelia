'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Button } from '@/components/ui/button';
import { notFoundHomeHref } from '@/lib/routes';

/**
 * «Ir al inicio» della pagina che non c'è (ADR-101): la pagina della radice non sa da dove arriva
 * chi la vede, il browser sì. Una fioreria che non c'è più riporta alle proprie fiorerie (`/app`),
 * tutto il resto alla home di chi compra.
 */
export function NotFoundHomeLink({ label }: { readonly label: string }) {
  return (
    <Button asChild>
      <Link href={notFoundHomeHref(usePathname())}>{label}</Link>
    </Button>
  );
}
