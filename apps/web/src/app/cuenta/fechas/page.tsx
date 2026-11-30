import { ArrowLeft } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { listBuyerOccasions } from '@floral/core';
import { Card, CardContent } from '@/components/ui/card';
import { getBuyerContext } from '@/lib/buyer';
import { accountRoutes, publicStoreRoutes } from '@/lib/routes';
import {
  addBuyerOccasionAction,
  removeBuyerOccasionAction,
  updateBuyerOccasionAction,
} from './actions';
import { BuyerOccasions } from './buyer-occasions';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('account.dates');
  return { title: t('title') };
}

/**
 * «Mis fechas especiales» di chi compra (M8-1, ADR-094): le date con il promemoria di Gardelia
 * (un'email qualche giorno prima), quelle nate da un ordine con «Pedir en {florería}» se la
 * fioreria prende ancora ordini online. Dati della persona: solo lei li vede e li cambia.
 */
export default async function BuyerDatesPage() {
  const ctx = await getBuyerContext(accountRoutes.dates);
  const occasions = await listBuyerOccasions(ctx);
  const t = await getTranslations();

  return (
    <div className="space-y-6">
      <Link
        href={accountRoutes.home}
        className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
      >
        <ArrowLeft className="size-4" aria-hidden="true" />
        {t('account.title')}
      </Link>
      <div>
        <h1 className="font-display text-3xl font-semibold tracking-tight">
          {t('account.dates.title')}
        </h1>
        <p className="mt-2 text-muted-foreground">{t('account.dates.subtitle')}</p>
      </div>
      <Card>
        <CardContent className="pt-6">
          <BuyerOccasions
            addAction={addBuyerOccasionAction}
            occasions={occasions.map((occasion) => ({
              id: occasion.id,
              type: occasion.type,
              label: occasion.label,
              personName: occasion.personName,
              month: occasion.month,
              day: occasion.day,
              year: occasion.year,
              remind: occasion.remind,
              remindDaysBefore: occasion.remindDaysBefore,
              shopName: occasion.shop?.name ?? null,
              shopHref:
                occasion.shop?.ordersOpen === true
                  ? publicStoreRoutes(occasion.shop.slug).home
                  : null,
              updateAction: updateBuyerOccasionAction.bind(null, occasion.id),
              removeAction: removeBuyerOccasionAction.bind(null, occasion.id),
            }))}
          />
        </CardContent>
      </Card>
    </div>
  );
}
