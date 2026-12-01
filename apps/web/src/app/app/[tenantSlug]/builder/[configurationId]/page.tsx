import { ArrowLeft, CircleCheck, Images, TriangleExclamationPoint } from 'lucide-react';
import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { cache } from 'react';
import {
  NotFoundError,
  hasPermission,
  getBouquetConfiguration,
  getBouquetPreview,
  getBouquetSketchPlan,
  getBuilderCatalog,
  getEntitlements,
  isAiPreviewAvailable,
  type BouquetConfigurationDto,
  type TenantContext,
} from '@floral/core';
import {
  BOUQUET_SIZE_HEIGHT_CM,
  BRAND,
  PHOTO_LIMITS,
  minorToDecimalString,
  isCurrencyCode,
} from '@floral/domain';
import { ArchiveControl } from '@/components/archive-control';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { kickAiDrainWhileWaiting } from '@/lib/ai-kick';
import { previewWaiting } from '@/lib/preview-waiting';
import { aiCreditsWhatsappLink } from '@/lib/platform-contact';
import { tenantRoutes } from '@/lib/routes';
import { getTenantContext } from '@/lib/tenant';
import {
  deleteDesignAction,
  removeDesignPhotoAction,
  requestAnotherPreviewAction,
  requestPreviewAction,
  saveDesignAction,
  setDesignArchivedAction,
  setDesignCoverAction,
  uploadDesignPhotoAction,
} from '../actions';
import { BouquetEditor } from '../bouquet-editor';
import { DeleteDesignControl } from '../delete-design-control';
import type { DesignPhotoData } from '../design-photo-step';
import { BuilderUpsell, builderOptions } from '../builder-ui';
import type { CoverControlData } from '../cover-control';
import type { PreviewPanelData } from '../preview-panel';

/** Una sola lettura per richiesta (metadata + pagina). */
const loadDesign = cache(
  async (ctx: TenantContext, configurationId: string): Promise<BouquetConfigurationDto | null> => {
    if (!(await getEntitlements(ctx)).bouquetBuilder) return null;
    try {
      return await getBouquetConfiguration(ctx, configurationId);
    } catch (error) {
      if (error instanceof NotFoundError) notFound();
      throw error;
    }
  },
);

export async function generateMetadata({
  params,
}: PageProps<'/app/[tenantSlug]/builder/[configurationId]'>): Promise<Metadata> {
  const { tenantSlug, configurationId } = await params;
  const design = await loadDesign(await getTenantContext(tenantSlug), configurationId);
  const t = await getTranslations('builder');
  return { title: design?.name ?? t('title') };
}

export default async function DesignPage({
  params,
  searchParams,
}: PageProps<'/app/[tenantSlug]/builder/[configurationId]'>) {
  const { tenantSlug, configurationId } = await params;
  const ctx = await getTenantContext(tenantSlug);
  const t = await getTranslations();
  const routes = tenantRoutes(ctx.tenantSlug);
  const back = (
    <Link
      href={routes.builder.list()}
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground"
    >
      <ArrowLeft className="size-4" />
      {t('common.back')}
    </Link>
  );

  const design = await loadDesign(ctx, configurationId);
  if (!design) {
    return (
      <div className="space-y-6">
        {back}
        <BuilderUpsell ctx={ctx} />
      </div>
    );
  }

  const catalog = await getBuilderCatalog(ctx);
  const options = await builderOptions(catalog, ctx.tenantSlug);
  const available = new Set(options.map((option) => option.id));
  const archived = design.status === 'ARCHIVED';
  const saved = (await searchParams).saved === '1';
  const format = await getFormatter();
  const previewState =
    !archived && isAiPreviewAvailable() ? await getBouquetPreview(ctx, design.id) : null;
  // Su Vercel un job rimasto indietro riparte mentre la pagina lo aspetta (ADR-037); con le
  // immagini in pausa (ADR-099) la coda non prende niente: nessun avvio.
  kickAiDrainWhileWaiting(
    previewWaiting({
      status: previewState?.preview?.status,
      stalled: previewState?.preview?.stalled ?? false,
      paused: previewState?.paused ?? false,
    }).kick,
  );
  const sketchPlan = previewState?.available ? await getBouquetSketchPlan(ctx, design.id) : null;
  // La copertina (ADR-098): il segno e i pulsanti sull'immagine che la pagina mostra.
  const cover = design.cover;
  const resetCover = setDesignCoverAction.bind(null, ctx.tenantSlug, design.id, 'AUTO', null);
  const coverFor = (image: { kind: 'PHOTO' } | { kind: 'AI'; jobId: string }): CoverControlData => {
    const isCover =
      cover !== null &&
      (image.kind === 'PHOTO'
        ? cover.kind === 'PHOTO'
        : cover.kind === 'AI' && cover.jobId === image.jobId);
    return {
      isCover,
      automatic: isCover && cover.automatic,
      choose: archived
        ? null
        : setDesignCoverAction.bind(
            null,
            ctx.tenantSlug,
            design.id,
            image.kind,
            image.kind === 'AI' ? image.jobId : null,
          ),
      reset: archived ? null : resetCover,
    };
  };
  const versionsHref = routes.builder.versions(design.id);
  const preview: PreviewPanelData | null =
    previewState?.available && previewState.quota && sketchPlan
      ? {
          simulated: previewState.simulated,
          paused: previewState.paused,
          outdated: previewState.outdated,
          mode: previewState.mode,
          retryLimitReached: previewState.retryLimitReached,
          anotherVersionFailed: previewState.anotherVersionFailed,
          sketch: {
            url: sketchPlan.version ? routes.builder.sketch(design.id, sketchPlan.version) : null,
            reason: sketchPlan.reason,
            maxStems: sketchPlan.maxStems,
            missing: sketchPlan.missing.map((item) => ({
              name: item.name,
              href: routes.catalog.item(item.id),
            })),
          },
          withoutSpecies: sketchPlan.withoutSpecies.map((item) => ({
            name: item.name,
            href: routes.catalog.item(item.id),
          })),
          quota: {
            includedLimit: previewState.quota.includedLimit,
            includedRemaining: previewState.quota.includedRemaining,
            extraRemaining: previewState.quota.extraRemaining,
            remaining: previewState.quota.remaining,
            renewsOn: format.dateTime(previewState.quota.periodEnd, {
              day: 'numeric',
              month: 'long',
              timeZone: ctx.timezone,
            }),
          },
          preview: previewState.preview
            ? {
                jobId: previewState.preview.jobId,
                status: previewState.preview.status,
                reused: previewState.preview.reused,
                styled: previewState.preview.styled,
                mode: previewState.preview.mode,
                verified: previewState.preview.verified,
                errorCode: previewState.preview.errorCode,
                countCheck: previewState.preview.countCheck,
                stalled: previewState.preview.stalled,
                imageUrl:
                  previewState.preview.status === 'SUCCEEDED'
                    ? routes.builder.preview(previewState.preview.jobId)
                    : null,
              }
            : null,
          designName: design.name,
          heightCm: design.size ? BOUQUET_SIZE_HEIGHT_CM[design.size] : null,
          cover:
            previewState.preview?.status === 'SUCCEEDED'
              ? coverFor({ kind: 'AI', jobId: previewState.preview.jobId })
              : null,
          productName: BRAND.productName,
          creditsLink: aiCreditsWhatsappLink(
            t('plans.creditsWhatsappText', { shop: ctx.tenantName }),
          ),
          requestAction: requestPreviewAction.bind(null, ctx.tenantSlug, design.id),
          anotherAction: requestAnotherPreviewAction.bind(null, ctx.tenantSlug, design.id),
        }
      : null;

  // Il passo "Foto del ramo" c'è sempre per un disegno attivo: la foto vera (ADR-052) non
  // dipende dall'AI; la scheda "Foto con IA" solo se l'AI è disponibile.
  const previewStep = !archived;
  const photo: DesignPhotoData | null = archived
    ? null
    : {
        current: design.photo ? { url: routes.builder.photo(design.photo.id) } : null,
        upload: uploadDesignPhotoAction.bind(null, ctx.tenantSlug, design.id),
        remove: removeDesignPhotoAction.bind(null, ctx.tenantSlug, design.id),
        canAddToReferences: hasPermission(ctx, 'builder:references:write'),
        maxSide: PHOTO_LIMITS.clientMaxSide,
        designName: design.name,
        cover: design.photo ? coverFor({ kind: 'PHOTO' }) : null,
        versionsHref,
      };

  return (
    <div className="space-y-6">
      {back}
      <PageHeader
        title={design.name}
        description={t('builder.subtitle')}
        actions={
          <div className="flex flex-wrap gap-2">
            {/* Le immagini del disegno, anche archiviato o dopo aver cambiato i fiori (ADR-098). */}
            <Button asChild variant="outline">
              <Link href={versionsHref}>
                <Images aria-hidden="true" />
                {t('builder.versions.title')}
              </Link>
            </Button>
            <ArchiveControl
              archived={archived}
              archiveAction={setDesignArchivedAction.bind(null, ctx.tenantSlug, design.id, true)}
              restoreAction={setDesignArchivedAction.bind(null, ctx.tenantSlug, design.id, false)}
              labels={{
                archive: t('builder.editor.archive'),
                restore: t('builder.editor.restore'),
                confirmTitle: t('builder.editor.archiveTitle'),
                confirmBody: t('builder.editor.archiveBody'),
              }}
            />
            {hasPermission(ctx, 'builder:delete') ? (
              <DeleteDesignControl
                action={deleteDesignAction.bind(null, ctx.tenantSlug, design.id)}
                inUse={design.inUse}
                labels={{
                  delete: t('builder.editor.delete'),
                  confirmTitle: t('builder.editor.deleteTitle'),
                  confirmBody: t('builder.editor.deleteBody'),
                  inUseTitle: t('builder.editor.deleteInUseTitle'),
                  inUseBody: t('builder.editor.deleteInUseBody'),
                }}
              />
            ) : null}
          </div>
        }
      />
      {saved && !archived ? (
        <Alert variant="success">
          <CircleCheck aria-hidden="true" />
          <AlertDescription>{t('builder.editor.savedNotice')}</AlertDescription>
        </Alert>
      ) : null}
      {archived ? (
        <Alert variant="warning">
          <TriangleExclamationPoint aria-hidden="true" />
          <AlertDescription>{t('builder.editor.archivedNotice')}</AlertDescription>
        </Alert>
      ) : null}
      <BouquetEditor
        currency={catalog.currency}
        laborFeeMinor={catalog.laborFeeMinor}
        options={options}
        unusableLines={design.lines
          .filter((line) => !available.has(line.catalogItemId))
          .map((line) => ({
            id: line.catalogItemId,
            name: line.variety ? `${line.name} · ${line.variety}` : line.name,
            quantity: line.quantity,
          }))}
        initial={{
          name: design.name,
          style: design.style ?? '',
          size: design.size ?? '',
          budget:
            design.budgetMinor !== null && isCurrencyCode(design.currency)
              ? minorToDecimalString(design.budgetMinor, design.currency)
              : '',
          notes: design.notes ?? '',
          quantities: Object.fromEntries(
            design.lines
              .filter((line) => available.has(line.catalogItemId))
              .map((line) => [line.catalogItemId, line.quantity]),
          ),
          colors: Object.fromEntries(
            design.lines.flatMap((line) =>
              line.color && available.has(line.catalogItemId)
                ? [[line.catalogItemId, line.color]]
                : [],
            ),
          ),
        }}
        savedTotalMinor={design.totalMinor}
        canViewCosts={catalog.canViewCosts}
        canQuote={catalog.canQuote && !archived}
        readOnly={archived}
        saveAction={saveDesignAction.bind(null, ctx.tenantSlug, design.id)}
        quoteHref={routes.quotes.new({ configurationId: design.id })}
        orderHref={
          hasPermission(ctx, 'orders:write') && !archived
            ? routes.orders.new({ configurationId: design.id })
            : null
        }
        catalogHref={routes.catalog.list()}
        listHref={routes.builder.list()}
        previewStep={previewStep}
        // Appena salvato: l'anteprima (facoltativa). Riaperto: il riepilogo, con tutti i passi.
        initialStep={saved && previewStep ? 3 : 4}
        preview={preview}
        photo={photo}
      />
    </div>
  );
}
