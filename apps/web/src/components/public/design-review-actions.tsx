'use client';

import { ShoppingBag } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import type { DesignLine } from '@floral/domain';
import { Button } from '@/components/ui/button';
import { writeDesignInBrowser } from '@/lib/storefront-design';

/**
 * I pulsanti di «Ver mi ramo» (M9-1): «Agregar al pedido» mette il ramo nel pedido (1 ramo, o
 * quelli che c'erano), con le sole righe che valgono ancora, e apre il modulo d'ordine; «Seguir
 * editando» torna ai passi. Il cookie si scrive solo con il clic: tornando indietro la pagina può
 * avere i dati di prima (revisione M9-1).
 */
export function DesignReviewActions({
  slug,
  lines,
  bouquets,
  canOrder,
  checkoutHref,
  editHref,
}: {
  readonly slug: string;
  readonly lines: readonly DesignLine[];
  readonly bouquets: number;
  readonly canOrder: boolean;
  readonly checkoutHref: string;
  readonly editHref: string;
}) {
  const t = useTranslations('storeDesigner');
  const router = useRouter();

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
