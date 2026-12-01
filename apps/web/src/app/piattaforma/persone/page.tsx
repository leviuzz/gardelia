import type { Metadata } from 'next';
import { getTranslations } from 'next-intl/server';
import { PageHeader } from '@/components/page-header';
import { getPlatformContext, platformMetadata } from '@/lib/platform';
import { findPersonAction } from './actions';
import { PersonSearchForm } from './person-search-form';

export function generateMetadata(): Promise<Metadata> {
  return platformMetadata('platform.people.title');
}

/**
 * Pannello della piattaforma (ADR-099): le persone. Si trovano per email (con un POST: l'email non
 * va mai nell'indirizzo) e si apre la scheda; dalle fiorerie si arriva alle persone della squadra.
 */
export default async function PlatformPeoplePage() {
  await getPlatformContext();
  const t = await getTranslations('platform.people');
  return (
    <div className="mx-auto max-w-2xl space-y-6">
      <PageHeader title={t('title')} description={t('subtitle')} />
      <PersonSearchForm action={findPersonAction} />
      <p className="text-xs text-muted-foreground">{t('fromShops')}</p>
    </div>
  );
}
