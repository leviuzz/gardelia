'use client';

import { Check, Flower2, Minus, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { useEffect, useMemo, useState } from 'react';
import {
  DESIGNER_LIMITS,
  DESIGNER_STEPS,
  setDesignLine,
  type Availability,
  type CatalogColor,
  type DesignerStep,
  type SaleUnit,
  type StoreDesign,
} from '@floral/domain';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/input';
import { money } from '@/lib/format';
import { writeDesignInBrowser } from '@/lib/storefront-design';
import { cn } from '@/lib/utils';

export interface DesignerBuilderItem {
  readonly id: string;
  readonly name: string;
  readonly variety: string | null;
  readonly step: DesignerStep;
  readonly saleUnit: SaleUnit;
  readonly priceMinor: number;
  readonly availability: Availability;
  /** I colori fra cui sceglie chi compra (già nella lingua della pagina); vuoto = niente scelta. */
  readonly colors: readonly { readonly color: CatalogColor; readonly label: string }[];
  readonly photoSrc: string | null;
}

/**
 * «Diseña tu ramo» (M9-1, ADR-092), la pagina di chi compra pensata per il telefono: quattro passi
 * (flores, follaje, papel o florero, listón y detalles) con le foto degli articoli offerti, − e +,
 * il colore dove serve, e in basso quanti fiori e il prezzo con l'armado. Il disegno resta nel
 * cookie della fioreria (solo ID, quantità e colori): prezzi e regole li rifà il server in «Ver mi
 * ramo» e all'invio.
 */
export function DesignerBuilder({
  slug,
  locale,
  currency,
  laborFeeMinor,
  items,
  initialDesign,
  reviewHref,
}: {
  readonly slug: string;
  readonly locale: string;
  readonly currency: string;
  readonly laborFeeMinor: number;
  readonly items: readonly DesignerBuilderItem[];
  readonly initialDesign: StoreDesign;
  readonly reviewHref: string;
}) {
  const t = useTranslations('storeDesigner');
  const tStore = useTranslations('publicStore');
  const fmt = (minor: number) => money(minor, currency, locale);
  const byId = useMemo(() => new Map(items.map((item) => [item.id, item])), [items]);
  // Solo le righe degli articoli offerti e ordinabili di adesso: il resto lo scarterebbe il server.
  const [design, setDesign] = useState<StoreDesign>(() => {
    const known = new Map(items.map((item) => [item.id, item]));
    const lines = initialDesign.lines.filter((line) => {
      const item = known.get(line.itemId);
      return item !== undefined && item.availability !== 'OUT_OF_STOCK';
    });
    return { bouquets: lines.length > 0 ? initialDesign.bouquets : 0, lines };
  });
  // I passi con almeno un articolo (i fiori ci sono sempre: senza, la pagina non c'è).
  const steps = DESIGNER_STEPS.filter((key) => items.some((item) => item.step === key));
  const [step, setStep] = useState<DesignerStep>(steps[0] ?? 'FLOWER');
  const [full, setFull] = useState(false);

  // Il cookie segue il disegno: tornando alla vetrina o a «Ver mi ramo» resta com'è.
  useEffect(() => {
    writeDesignInBrowser(slug, design);
  }, [slug, design]);

  const lineOf = (itemId: string) => design.lines.find((line) => line.itemId === itemId) ?? null;

  function change(itemId: string, quantity: number, color?: CatalogColor | null) {
    const item = byId.get(itemId);
    if (!item) return;
    // Carta e florero sono uno solo: sceglierne uno toglie quello di prima.
    const replaces =
      item.step === 'PACKAGING' && quantity > 0
        ? items.filter((other) => other.step === 'PACKAGING').map((other) => other.id)
        : undefined;
    const result = setDesignLine(design, { itemId, quantity, color, replaces });
    setFull(result.full);
    if (!result.full) setDesign(result.design);
  }

  function clearPackaging() {
    setFull(false);
    setDesign((current) => {
      const lines = current.lines.filter((line) => byId.get(line.itemId)?.step !== 'PACKAGING');
      return { bouquets: lines.length > 0 ? current.bouquets : 0, lines };
    });
  }

  const chosen = design.lines.flatMap((line) => {
    const item = byId.get(line.itemId);
    return item ? [{ line, item }] : [];
  });
  const piecesIn = (key: DesignerStep) =>
    chosen
      .filter((entry) => entry.item.step === key)
      .reduce((sum, entry) => sum + entry.line.quantity, 0);
  const flowers = piecesIn('FLOWER');
  const componentsMinor = chosen.reduce(
    (sum, entry) => sum + entry.item.priceMinor * entry.line.quantity,
    0,
  );
  // Il prezzo indicativo, con le regole del Diseñador: i componenti più l'armado (lo rifà il server).
  const total = flowers > 0 ? componentsMinor + laborFeeMinor : componentsMinor;
  const stepIndex = Math.max(0, steps.indexOf(step));
  const stepItems = items.filter((item) => item.step === step);
  const packagingChosen = chosen.some((entry) => entry.item.step === 'PACKAGING');

  function priceLabel(item: DesignerBuilderItem): string {
    return item.saleUnit === 'PIECE'
      ? fmt(item.priceMinor)
      : tStore('pricePerUnit', {
          price: fmt(item.priceMinor),
          unit: tStore(`units.${item.saleUnit}`),
        });
  }

  function colorSelect(item: DesignerBuilderItem) {
    const line = lineOf(item.id);
    if (!line || item.colors.length === 0) return null;
    const id = `designer-color-${item.id}`;
    return (
      <span className="mt-2 flex flex-wrap items-center gap-2">
        <label htmlFor={id} className="text-xs font-medium">
          {t('color')}
        </label>
        <NativeSelect
          id={id}
          value={line.color ?? ''}
          onChange={(event) => {
            const option = item.colors.find((entry) => entry.color === event.target.value);
            change(item.id, line.quantity, option?.color ?? null);
          }}
          className="h-9 w-auto text-sm"
        >
          <option value="">{tStore('colorShopChooses')}</option>
          {item.colors.map((option) => (
            <option key={option.color} value={option.color}>
              {option.label}
            </option>
          ))}
        </NativeSelect>
      </span>
    );
  }

  function itemRow(item: DesignerBuilderItem) {
    const line = lineOf(item.id);
    const quantity = line?.quantity ?? 0;
    const soldOut = item.availability === 'OUT_OF_STOCK';
    const packaging = item.step === 'PACKAGING';
    return (
      <li key={item.id} className="py-3 first:pt-0" data-testid="designer-item">
        <div className="flex flex-wrap items-center gap-3">
          <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-xl border bg-muted">
            {item.photoSrc ? (
              // eslint-disable-next-line @next/next/no-img-element -- foto servite dall'app, già ridotte.
              <img src={item.photoSrc} alt="" loading="lazy" className="size-full object-cover" />
            ) : (
              <Flower2 className="size-6 text-muted-foreground" aria-hidden="true" />
            )}
          </span>
          <span className="min-w-0 flex-1 basis-36">
            <span className="block text-sm font-medium break-words">{item.name}</span>
            {item.variety ? (
              <span className="block text-xs text-muted-foreground">{item.variety}</span>
            ) : null}
            <span className="block text-sm text-muted-foreground tabular-nums">
              {priceLabel(item)}
            </span>
            {soldOut ? (
              <Badge variant="muted" className="mt-1">
                {tStore('availability.OUT_OF_STOCK')}
              </Badge>
            ) : null}
            {colorSelect(item)}
          </span>
          {soldOut ? null : packaging ? (
            <span className="ml-auto shrink-0">
              {quantity > 0 ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  aria-pressed="true"
                  onClick={() => change(item.id, 0)}
                >
                  <Check />
                  {t('chosen')}
                </Button>
              ) : (
                <Button
                  type="button"
                  size="sm"
                  aria-pressed="false"
                  aria-label={t('choose', { name: item.name })}
                  onClick={() => change(item.id, 1)}
                >
                  {t('chooseShort')}
                </Button>
              )}
            </span>
          ) : (
            <span className="ml-auto flex shrink-0 items-center gap-1">
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t('less', { name: item.name })}
                disabled={quantity === 0}
                onClick={() => change(item.id, quantity - 1)}
              >
                <Minus />
              </Button>
              <span
                className="w-10 text-center text-sm font-semibold tabular-nums"
                aria-live="polite"
                data-testid="designer-quantity"
              >
                {quantity}
              </span>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={t('more', { name: item.name })}
                disabled={quantity >= DESIGNER_LIMITS.quantityMax}
                onClick={() => change(item.id, quantity + 1)}
              >
                <Plus />
              </Button>
            </span>
          )}
        </div>
      </li>
    );
  }

  return (
    <div className="mt-6 max-w-3xl space-y-5" data-testid="designer-builder">
      <nav aria-label={t('stepsLabel')} className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
        {steps.map((key, index) => {
          const pieces = piecesIn(key);
          return (
            <button
              key={key}
              type="button"
              aria-pressed={step === key}
              onClick={() => setStep(key)}
              className={cn(
                'shrink-0 rounded-full border px-3 py-1.5 text-sm transition-colors outline-none focus-visible:ring-[3px] focus-visible:ring-ring/40',
                step === key
                  ? 'border-primary bg-primary text-primary-foreground'
                  : 'bg-card hover:border-primary/50',
              )}
            >
              {index + 1}. {t(`steps.${key}`)}
              {pieces > 0 ? <span className="ml-1 tabular-nums">· {pieces}</span> : null}
            </button>
          );
        })}
      </nav>

      <section aria-labelledby="designer-step-title" className="rounded-2xl border bg-card p-4">
        <h2 id="designer-step-title" className="font-display text-xl font-semibold">
          {t(`steps.${step}`)}
        </h2>
        <p className="mt-1 text-sm text-muted-foreground">{t(`stepHints.${step}`)}</p>
        {step === 'PACKAGING' ? (
          <button
            type="button"
            aria-pressed={!packagingChosen}
            onClick={clearPackaging}
            className={cn(
              'mt-3 flex w-full items-center gap-2 rounded-xl border px-3 py-2.5 text-left text-sm transition-colors',
              !packagingChosen
                ? 'border-primary bg-primary/5 font-medium'
                : 'hover:border-primary/50',
            )}
          >
            {!packagingChosen ? (
              <Check className="size-4 text-primary" aria-hidden="true" />
            ) : (
              <X className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
            {t('noPackaging')}
          </button>
        ) : null}
        <ul className="mt-4 divide-y">{stepItems.map((item) => itemRow(item))}</ul>
        <div className="mt-4 flex items-center justify-between gap-3">
          {stepIndex > 0 ? (
            <Button type="button" variant="ghost" onClick={() => setStep(steps[stepIndex - 1]!)}>
              {t('previous')}
            </Button>
          ) : (
            <span />
          )}
          {stepIndex < steps.length - 1 ? (
            <Button type="button" variant="outline" onClick={() => setStep(steps[stepIndex + 1]!)}>
              {t('next')}
            </Button>
          ) : null}
        </div>
      </section>

      {full ? (
        <Alert variant="warning" role="status">
          <AlertDescription>{t('full', { count: DESIGNER_LIMITS.lines })}</AlertDescription>
        </Alert>
      ) : null}

      <div
        className="sticky bottom-0 z-20 -mx-4 border-t bg-background/95 px-4 py-3 backdrop-blur sm:mx-0 sm:rounded-2xl sm:border"
        data-testid="designer-bar"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm">
            <span className="font-semibold">{t('barFlowers', { count: flowers })}</span>
            <span aria-hidden="true"> · </span>
            <span className="tabular-nums" data-testid="designer-total">
              {fmt(total)}
            </span>
          </p>
          {flowers > 0 ? (
            <Button asChild>
              <Link href={reviewHref} prefetch={false}>
                {t('review')}
              </Link>
            </Button>
          ) : (
            <Button type="button" disabled>
              {t('review')}
            </Button>
          )}
        </div>
        <p className="mt-1 text-xs text-muted-foreground">
          {flowers > 0
            ? laborFeeMinor > 0
              ? t('laborIncluded', { fee: fmt(laborFeeMinor) })
              : t('priceFromServer')
            : t('needFlower')}
        </p>
      </div>
    </div>
  );
}
