import { ArrowLeft, Download, ExternalLink, FlaskConical, History, ImageIcon } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import {
  NotFoundError,
  getBouquetConfiguration,
  getEntitlements,
  listDesignVersions,
  type BouquetConfigurationDto,
  type DesignVersionDto,
  type DesignVersionsDto,
} from '@floral/core';
import { PrivateImage } from '@/components/common/private-image';
import { EmptyState, PageHeader } from '@/components/page-header';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import { setDesignCoverAction } from '../../actions';
import { BuilderUpsell } from '../../builder-ui';
import { CoverControl } from '../../cover-control';

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations('builder.versions');
  return { title: t('title') };
}

/**
 * «Tutte le versioni» di un disegno (ADR-098): la foto vera e le immagini dell'IA, dalla più
 * nuova (le ultime 30), con «Usa come copertina» su quelle dei fiori di adesso.
 */
export default async function DesignVersionsPage({
  params,
}: PageProps<'/app/[tenantSlug]/builder/[configurationId]/versions'>) {
  const { tenantSlug, configurationId } = await params;
  const ctx = await getTenantContext(tenantSlug);
  const t = await getTranslations();
  const format = await getFormatter();
  const routes = tenantRoutes(ctx.tenantSlug);
  const back = (
    <Link
      href={routes.builder.design(configurationId)}
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" />
      {t('builder.versions.back')}
    </Link>
  );
  if (!(await getEntitlements(ctx)).bouquetBuilder) {
    return (
      <div className="space-y-6">
        {back}
        <BuilderUpsell ctx={ctx} />
      </div>
    );
  }

  let design: BouquetConfigurationDto;
  let listed: DesignVersionsDto;
  try {
    // Prima il disegno, poi le sue immagini: un ID di un'altra fioreria lascia un solo evento di
    // sicurezza (in parallelo ogni lettura ne scriverebbe uno, ADR-101).
    design = await getBouquetConfiguration(ctx, configurationId);
    listed = await listDesignVersions(ctx, design.id);
  } catch (error) {
    if (error instanceof NotFoundError) notFound();
    throw error;
  }
  const active = design.status === 'ACTIVE';
  const cover = listed.cover;
  const reset = active
    ? setDesignCoverAction.bind(null, ctx.tenantSlug, design.id, 'AUTO', null)
    : null;
  const day = (date: Date) =>
    format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short', timeZone: ctx.timezone });
  const modeLabel = (version: DesignVersionDto) =>
    version.mode === 'EXACT'
      ? version.verified
        ? t('builder.versions.exactVerified')
        : t('builder.versions.exact')
      : t('builder.versions.prompt');

  return (
    <div className="space-y-6">
      {back}
      <PageHeader
        title={t('builder.versions.title')}
        description={t('builder.versions.subtitle', { name: design.name })}
      />

      {design.photo ? (
        <section className="space-y-3" aria-labelledby="design-photo-heading">
          <h2 id="design-photo-heading" className="font-semibold">
            {t('builder.versions.photoTitle')}
          </h2>
          <Card className="max-w-sm">
            <CardContent className="space-y-3">
              <a href={routes.builder.photo(design.photo.id)} target="_blank" rel="noreferrer">
                <PrivateImage
                  src={routes.builder.photo(design.photo.id, 'thumb')}
                  alt={t('builder.photo.alt', { name: design.name })}
                  className="aspect-square w-full rounded-xl border bg-muted object-cover"
                />
              </a>
              <CoverControl
                data={{
                  isCover: cover?.kind === 'PHOTO',
                  automatic: cover?.kind === 'PHOTO' && cover.automatic,
                  choose: active
                    ? setDesignCoverAction.bind(null, ctx.tenantSlug, design.id, 'PHOTO', null)
                    : null,
                  reset,
                }}
              />
            </CardContent>
          </Card>
        </section>
      ) : null}

      <section className="space-y-3" aria-labelledby="design-images-heading">
        <h2 id="design-images-heading" className="font-semibold">
          {t('builder.versions.imagesTitle')}
        </h2>
        {listed.versions.length === 0 ? (
          <EmptyState
            icon={<ImageIcon />}
            title={t('builder.versions.emptyTitle')}
            body={t('builder.versions.emptyBody')}
          />
        ) : (
          <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {listed.versions.map((version) => (
              <li key={version.jobId}>
                <Card className="h-full">
                  <CardContent className="space-y-3">
                    <a
                      href={routes.builder.preview(version.jobId)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <PrivateImage
                        src={routes.builder.preview(version.jobId, 'thumb')}
                        alt={t('builder.versions.alt', {
                          name: design.name,
                          date: day(version.createdAt),
                        })}
                        className="aspect-square w-full rounded-xl border bg-muted object-cover"
                      />
                    </a>
                    <div className="flex flex-wrap gap-1.5">
                      <Badge
                        variant={
                          version.mode === 'EXACT' && version.verified ? 'success' : 'secondary'
                        }
                      >
                        {modeLabel(version)}
                      </Badge>
                      {version.current ? null : (
                        <Badge variant="muted">
                          <History aria-hidden="true" />
                          {t('builder.versions.previous')}
                        </Badge>
                      )}
                      {version.simulated ? (
                        <Badge variant="warning">
                          <FlaskConical aria-hidden="true" />
                          {t('builder.versions.simulated')}
                        </Badge>
                      ) : null}
                    </div>
                    <p className="text-xs text-muted-foreground">{day(version.createdAt)}</p>
                    <CoverControl
                      data={{
                        isCover: version.isCover,
                        automatic: version.isCover && (cover?.automatic ?? false),
                        choose:
                          active && version.current
                            ? setDesignCoverAction.bind(
                                null,
                                ctx.tenantSlug,
                                design.id,
                                'AI',
                                version.jobId,
                              )
                            : null,
                        reset,
                      }}
                    />
                    <div className="flex flex-wrap gap-2">
                      <Button asChild variant="outline" size="sm">
                        <a
                          href={routes.builder.preview(version.jobId)}
                          target="_blank"
                          rel="noreferrer"
                        >
                          <ExternalLink aria-hidden="true" />
                          {t('builder.versions.open')}
                        </a>
                      </Button>
                      <Button asChild variant="ghost" size="sm">
                        <a href={routes.builder.preview(version.jobId, 'download')} download>
                          <Download aria-hidden="true" />
                          {t('builder.versions.download')}
                        </a>
                      </Button>
                    </div>
                  </CardContent>
                </Card>
              </li>
            ))}
          </ul>
        )}
        {listed.more ? (
          <p className="text-sm text-muted-foreground">
            {t('builder.versions.more', { count: listed.versions.length })}
          </p>
        ) : null}
        {listed.versions.some((version) => !version.current) ? (
          <p className="text-sm text-muted-foreground">{t('builder.versions.previousHint')}</p>
        ) : null}
      </section>
    </div>
  );
}
