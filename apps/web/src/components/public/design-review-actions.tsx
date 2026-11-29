'use client';

import { ShoppingBag } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useEffect } from 'react';
import type { DesignLine } from '@floral/domain';
import { Button } from '@/components/ui/button';
import { writeDesignInBrowser } from '@/lib/storefront-design';

/**
 * I pulsanti di «Ver mi ramo» (M9-1): «Agregar al pedido» mette il ramo nel pedido (1 ramo, o
 * quelli che c'erano) e apre il modulo d'ordine; «Seguir editando» torna ai passi. Se il server ha
 * scartato delle righe (articoli non più offerti o esauriti), il cookie si riscrive con quelle che
 * valgono ancora.
 */
export function DesignReviewActions({
  slug,
  lines,
  bouquets,
  dropped,
  canOrder,
  checkoutHref,
  editHref,
}: {
  readonly slug: string;
  readonly lines: readonly DesignLine[];
  readonly bouquets: number;
  readonly dropped: number;
  readonly canOrder: boolean;
  readonly checkoutHref: string;
  readonly editHref: string;
}) {
  const t = useTranslations('storeDesigner');
  const router = useRouter();

  useEffect(() => {
    if (dropped > 0) writeDesignInBrowser(slug, { bouquets, lines });
  }, [slug, lines, bouquets, dropped]);

  return (
    <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
      {canOrder ? (
        <Button
          type="button"
          size="lg"
          onClick={() => {
            writeDesignInBrowser(slug, { bouquets: Math.max(1, bouquets), lines });
            router.push(checkoutHref);
          }}
        >
          <ShoppingBag />
          {bouquets > 0 ? t('goToOrder') : t('addToOrder')}
        </Button>
      ) : null}
      <Button asChild variant="outline" size="lg">
        <Link href={editHref} prefetch={false}>
          {t('keepEditing')}
        </Link>
      </Button>
    </div>
  );
}
