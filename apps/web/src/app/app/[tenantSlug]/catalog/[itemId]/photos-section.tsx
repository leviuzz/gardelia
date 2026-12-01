import {
  ArrowLeft,
  ArrowRight,
  ImageIcon,
  LoaderCircle,
  Pause,
  Scissors,
  Star,
} from 'lucide-react';
import { getTranslations } from 'next-intl/server';
import {
  getPlatformPauses,
  hasPermission,
  listCatalogItemPhotos,
  photoCutoutsAvailable,
  type CatalogItemDto,
  type TenantContext,
} from '@floral/core';
import { PHOTO_LIMITS, allowsPhotos, canRequestCutout, photoByColor } from '@floral/domain';
import { ColorSwatch } from '@/components/common/color-swatch';
import { CutoutAutoRefresh, RequestCutoutButton } from '@/components/photos/cutout-parts';
import { ActionButton } from '@/components/form/action-button';
import { RemovePhotoButton } from '@/components/photos/photo-upload-parts';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { tenantRoutes } from '@/lib/routes';
import { cn } from '@/lib/utils';
import {
  archiveCatalogPhotoAction,
  moveCatalogPhotoAction,
  requestPhotoCutoutAction,
  uploadCatalogPhotoAction,
} from '../photo-actions';
import { CatalogPhotoUploader } from './catalog-photo-uploader';
import { PrivateImage } from '@/components/common/private-image';
import { kickAiDrainWhileWaiting } from '@/lib/ai-kick';

/**
 * Foto dell'articolo: griglia, vista e colore, caricamento e rimozione (solo chi gestisce).
 * Con lo scontorno attivo (ADR-033) ogni foto mostra la sua versione senza fondo, o lo stato
 * del ritaglio con il consiglio per rifarla.
 */
export async function PhotosSection({ ctx, item }: { ctx: TenantContext; item: CatalogItemDto }) {
  if (!allowsPhotos(item.type)) return null;
  const t = await getTranslations();
  const photos = await listCatalogItemPhotos(ctx, item.id);
  const canWrite = hasPermission(ctx, 'catalog:write') && item.status === 'ACTIVE';
  const cutouts = photoCutoutsAvailable();
  // ADR-099: con le immagini con l'IA in pausa i ritagli aspettano la ripresa.
  const cutoutsPaused = cutouts && (await getPlatformPauses(ctx)).aiImagesPaused;
  const byColor = photoByColor(item.type);
  const remaining = Math.max(0, PHOTO_LIMITS.perItem - photos.length);
  const slug = ctx.tenantSlug;
  const colorLabel = (color: string) => t(`catalog.colors.${color}`);
  const anyPending = photos.some((photo) => photo.cutoutStatus === 'PENDING');
  // Su Vercel uno scontorno rimasto indietro riparte mentre la pagina lo aspetta (ADR-037).
  kickAiDrainWhileWaiting(anyPending && !cutoutsPaused);

  return (
    <Card>
      <CardHeader>
        <CardTitle className="font-display text-xl">{t('photos.title')}</CardTitle>
        <CardDescription className="space-y-1">
          <span className="block">
            {byColor
              ? t('photos.subtitleByColor')
              : item.type === 'CUT_FLOWER' || item.type === 'FOLIAGE'
                ? t('photos.subtitleFlower')
                : t('photos.subtitleOther')}
          </span>
          <span className="block">{t('photos.background')}</span>
          <span className="block">
            {t('photos.usage')}
            {cutouts ? ` ${t('photos.cutoutAuto')}` : null}
          </span>
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-6">
        {/* In pausa i ritagli in coda non partono: niente ricariche a vuoto. */}
        <CutoutAutoRefresh active={anyPending && !cutoutsPaused} />
        {cutoutsPaused ? (
          <Alert variant="warning" data-testid="cutouts-paused">
            <Pause aria-hidden="true" />
            <AlertDescription>{t('photos.cutoutPaused')}</AlertDescription>
          </Alert>
        ) : null}
        {photos.length === 0 ? (
          <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed bg-muted/30 p-6 text-center text-sm text-muted-foreground">
            <ImageIcon className="size-6" aria-hidden="true" />
            {t('photos.empty')}
          </div>
        ) : (
          <div className="space-y-2">
            <p className="text-xs text-muted-foreground">
              {t('photos.count', { count: photos.length, max: PHOTO_LIMITS.perItem })}
            </p>
            <ul
              className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4"
              data-testid="item-photos"
            >
              {photos.map((photo, index) => {
                const view = t(`photos.views.${photo.view}`);
                const alt = photo.color
                  ? t('photos.altColor', { name: item.name, color: colorLabel(photo.color), view })
                  : t('photos.alt', { name: item.name, view });
                const cutoutReady = photo.cutoutStatus === 'READY';
                const src = tenantRoutes(slug).catalog.photo(
                  photo.id,
                  cutoutReady ? 'cutout-thumb' : 'thumb',
                );
                return (
                  <li
                    key={photo.id}
                    className="relative"
                    data-cutout={photo.cutoutStatus ?? 'NONE'}
                  >
                    <figure className="space-y-1.5">
                      <PrivateImage
                        src={src}
                        alt={cutoutReady ? t('photos.cutoutAlt', { description: alt }) : alt}
                        className={cn(
                          'aspect-square w-full rounded-xl border',
                          cutoutReady
                            ? 'bg-checkerboard object-contain p-2'
                            : 'bg-muted object-cover',
                        )}
                      />
                      <figcaption className="space-y-1.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {/* La prima foto è la copertina (vetrina, catalogo, Diseñador). */}
                          {index === 0 && photos.length > 1 ? (
                            <Badge className="gap-1">
                              <Star className="size-3" aria-hidden="true" />
                              {t('photos.cover')}
                            </Badge>
                          ) : null}
                          <Badge variant="secondary">{view}</Badge>
                          {photo.color ? (
                            <Badge variant="outline" className="gap-1.5">
                              <ColorSwatch color={photo.color} size="xs" />
                              {colorLabel(photo.color)}
                            </Badge>
                          ) : null}
                          {cutoutReady ? (
                            <Badge variant="outline" className="gap-1">
                              <Scissors className="size-3" aria-hidden="true" />
                              {t('photos.cutoutReady')}
                            </Badge>
                          ) : null}
                          {photo.cutoutStatus === 'PENDING' ? (
                            <Badge variant="outline" className="gap-1" role="status">
                              <LoaderCircle className="size-3 animate-spin" aria-hidden="true" />
                              {t('photos.cutoutPending')}
                            </Badge>
                          ) : null}
                        </div>
                        {photo.cutoutStatus === 'FAILED' && photo.cutoutError ? (
                          <p className="text-xs leading-relaxed text-muted-foreground">
                            {t(`photos.cutoutErrors.${photo.cutoutError}`)}
                          </p>
                        ) : null}
                        {canWrite &&
                        cutouts &&
                        canRequestCutout(photo.cutoutStatus, photo.cutoutError) ? (
                          <RequestCutoutButton
                            action={requestPhotoCutoutAction.bind(null, slug, photo.id)}
                            label={
                              photo.cutoutStatus === null
                                ? t('photos.cutoutRequest')
                                : t('photos.cutoutRetry')
                            }
                          />
                        ) : null}
                        {/* Ordine delle foto (M1): copertina e frecce, senza trascinare. */}
                        {canWrite && photos.length > 1 ? (
                          <div className="flex flex-wrap items-center gap-1.5">
                            <ActionButton
                              action={moveCatalogPhotoAction.bind(null, slug, photo.id, 'earlier')}
                              variant="outline"
                              size="icon"
                              icon={<ArrowLeft />}
                              disabled={index === 0}
                              aria-label={t('photos.moveEarlier', { index: index + 1 })}
                            />
                            <ActionButton
                              action={moveCatalogPhotoAction.bind(null, slug, photo.id, 'later')}
                              variant="outline"
                              size="icon"
                              icon={<ArrowRight />}
                              disabled={index === photos.length - 1}
                              aria-label={t('photos.moveLater', { index: index + 1 })}
                            />
                            {index > 0 ? (
                              <ActionButton
                                action={moveCatalogPhotoAction.bind(null, slug, photo.id, 'first')}
                                variant="outline"
                                size="sm"
                                icon={<Star />}
                                aria-label={t('photos.makeCoverAria', { index: index + 1 })}
                              >
                                {t('photos.makeCover')}
                              </ActionButton>
                            ) : null}
                          </div>
                        ) : null}
                      </figcaption>
                    </figure>
                    {canWrite ? (
                      <div className="absolute top-2 right-2">
                        <RemovePhotoButton
                          action={archiveCatalogPhotoAction.bind(null, slug, photo.id)}
                          label={t('photos.remove')}
                        />
                      </div>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          </div>
        )}

        {canWrite ? (
          remaining > 0 ? (
            <CatalogPhotoUploader
              upload={uploadCatalogPhotoAction.bind(null, slug, item.id)}
              colors={item.colors.map((color) => ({ value: color, label: colorLabel(color) }))}
              byColor={byColor}
              remaining={remaining}
              maxSide={PHOTO_LIMITS.clientMaxSide}
            />
          ) : (
            <p className="text-sm text-muted-foreground">
              {t('photos.limitReached', { max: PHOTO_LIMITS.perItem })}
            </p>
          )
        ) : null}
      </CardContent>
    </Card>
  );
}
