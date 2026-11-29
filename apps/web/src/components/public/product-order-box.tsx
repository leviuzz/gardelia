'use client';

import { Minus, Plus, ShoppingBag, Zap } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { useState } from 'react';
import { toast } from 'sonner';
import {
  MARKETPLACE_ORDER_LIMITS,
  type CartArrange,
  type CatalogColor,
  type ColorChoice,
} from '@floral/domain';
import { ColorSwatch } from '@/components/common/color-swatch';
import { Button } from '@/components/ui/button';
import { Checkbox, Input } from '@/components/ui/input';
import { useStoreCart } from './storefront-cart';

/** Una riga della ricetta di cui chi compra sceglie il colore, con i nomi nella lingua della pagina. */
export interface ColorChoiceView {
  readonly tag: string;
  readonly name: string;
  readonly colors: readonly { readonly color: CatalogColor; readonly label: string }[];
}

/** «Ármalo en ramo» (M2-2) come lo mostra la pagina: prezzo già scritto, colori della carta. */
export interface ArrangeView {
  readonly feeLabel: string;
  /** Prezzo 0: «sin costo». */
  readonly free: boolean;
  /** Steli minimi per i fiori a stelo; null per i manojos. */
  readonly minStems: number | null;
  /** I colori fra cui scegliere (almeno due), o vuoto: sceglie la fioreria. */
  readonly paperColors: readonly { readonly color: CatalogColor; readonly label: string }[];
}

const CHOICE_CLASSES =
  'flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 py-2 text-sm has-[:checked]:border-primary has-[:checked]:bg-secondary has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/30';

/**
 * Quantità, colori a scelta (M2-1), «Ármalo en ramo» (M2-2), «Agregar al pedido» e «Pedir ahora»
 * nella pagina del prodotto (M1): il carrello è il cookie della fioreria; «Pedir ahora» lo aggiorna
 * e apre il modulo d'ordine. Un prodotto già nel carrello parte dalla sua quantità e dalle sue
 * scelte, e le aggiorna invece di sommare. Nell'anteprima della fioreria (M1-2, `disabled`) si vede
 * tutto ma niente si preme.
 */
export function ProductOrderBox({
  slug,
  itemId,
  name,
  checkoutHref,
  colorChoices = [],
  inCart = null,
  arrange = null,
  disabled = false,
}: {
  readonly slug: string;
  readonly itemId: string;
  readonly name: string;
  readonly checkoutHref: string;
  readonly colorChoices?: readonly ColorChoiceView[];
  readonly inCart?: {
    readonly quantity: number;
    readonly choices: readonly ColorChoice[];
    readonly arrange?: CartArrange | null;
  } | null;
  readonly arrange?: ArrangeView | null;
  readonly disabled?: boolean;
}) {
  const t = useTranslations('publicStore');
  const router = useRouter();
  const { set, pending } = useStoreCart(slug);
  const [quantity, setQuantity] = useState(inCart?.quantity ?? 1);
  // Per riga: il colore scelto, o '' = «Que elija la florería».
  const [colors, setColors] = useState<Readonly<Record<string, CatalogColor | ''>>>(() =>
    Object.fromEntries((inCart?.choices ?? []).map((choice) => [choice.tag, choice.color])),
  );
  const [saved, setSaved] = useState(inCart !== null);
  // La confezione chiesta (M2-2) e il colore della carta ('' = «Que elija la florería»).
  const [arranged, setArranged] = useState(Boolean(arrange && inCart?.arrange));
  const [paperColor, setPaperColor] = useState<CatalogColor | ''>(inCart?.arrange?.color ?? '');
  const tooFewStems =
    arrange !== null && arranged && arrange.minStems !== null && quantity < arrange.minStems;
  const max = MARKETPLACE_ORDER_LIMITS.quantityMax;
  const clamp = (value: number) => Math.min(Math.max(Math.trunc(value) || 1, 1), max);
  const choices = (): ColorChoice[] =>
    colorChoices.flatMap((line) => {
      const color = colors[line.tag];
      return color ? [{ tag: line.tag, color }] : [];
    });
  const save = (): boolean => {
    const confection = arrange && arranged ? { color: paperColor || null } : null;
    if (!set(itemId, quantity, { choices: choices(), arrange: confection })) return false;
    setSaved(true);
    return true;
  };

  return (
    <div className="space-y-4" data-testid="product-order">
      {colorChoices.map((line) => {
        const group = `color-${line.tag}`;
        return (
          <fieldset key={line.tag} className="space-y-2" data-testid="color-choice">
            <legend className="text-sm font-semibold">
              {t('colorChoose', { name: line.name })}
            </legend>
            <div className="flex flex-wrap gap-2">
              <label className={CHOICE_CLASSES}>
                <input
                  type="radio"
                  name={group}
                  value=""
                  checked={!colors[line.tag]}
                  disabled={disabled}
                  onChange={() => setColors((current) => ({ ...current, [line.tag]: '' }))}
                  className="sr-only"
                />
                {t('colorShopChooses')}
              </label>
              {line.colors.map((option) => (
                <label key={option.color} className={CHOICE_CLASSES}>
                  <input
                    type="radio"
                    name={group}
                    value={option.color}
                    checked={colors[line.tag] === option.color}
                    disabled={disabled}
                    onChange={() =>
                      setColors((current) => ({ ...current, [line.tag]: option.color }))
                    }
                    className="sr-only"
                  />
                  <ColorSwatch color={option.color} />
                  {option.label}
                </label>
              ))}
            </div>
          </fieldset>
        );
      })}
      {colorChoices.length > 0 ? (
        <p className="text-xs text-muted-foreground">{t('colorChoiceHint')}</p>
      ) : null}

      {arrange ? (
        <div className="space-y-3 rounded-xl border p-3" data-testid="product-arrange">
          <label className="flex cursor-pointer items-start gap-3">
            <Checkbox
              checked={arranged}
              disabled={disabled}
              onChange={(event) => setArranged(event.target.checked)}
              className="mt-0.5"
            />
            <span className="grid gap-0.5 text-sm">
              <span className="font-medium">
                {arrange.free
                  ? t('arrange.labelFree')
                  : t('arrange.label', { fee: arrange.feeLabel })}
              </span>
              <span className="text-muted-foreground">
                {arrange.minStems !== null
                  ? t('arrange.hintStems', { count: arrange.minStems })
                  : t('arrange.hint')}
              </span>
            </span>
          </label>
          {arranged && arrange.paperColors.length > 0 ? (
            <fieldset className="space-y-2" data-testid="arrange-paper">
              <legend className="text-sm font-semibold">{t('arrange.paperColor')}</legend>
              <div className="flex flex-wrap gap-2">
                <label className={CHOICE_CLASSES}>
                  <input
                    type="radio"
                    name="arrange-paper"
                    value=""
                    checked={paperColor === ''}
                    disabled={disabled}
                    onChange={() => setPaperColor('')}
                    className="sr-only"
                  />
                  {t('colorShopChooses')}
                </label>
                {arrange.paperColors.map((option) => (
                  <label key={option.color} className={CHOICE_CLASSES}>
                    <input
                      type="radio"
                      name="arrange-paper"
                      value={option.color}
                      checked={paperColor === option.color}
                      disabled={disabled}
                      onChange={() => setPaperColor(option.color)}
                      className="sr-only"
                    />
                    <ColorSwatch color={option.color} />
                    {option.label}
                  </label>
                ))}
              </div>
            </fieldset>
          ) : null}
          {tooFewStems && arrange.minStems !== null ? (
            <p className="text-sm text-destructive" role="alert">
              {t('arrange.needStems', { count: arrange.minStems })}
            </p>
          ) : null}
        </div>
      ) : null}

      <div className="flex items-center gap-2">
        <label htmlFor="product-quantity" className="text-sm font-medium">
          {t('quantity')}
        </label>
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t('quantityLess', { name })}
          disabled={disabled || quantity <= 1}
          onClick={() => setQuantity((value) => clamp(value - 1))}
        >
          <Minus />
        </Button>
        <Input
          id="product-quantity"
          type="number"
          inputMode="numeric"
          min={1}
          max={max}
          step={1}
          value={quantity}
          disabled={disabled}
          onChange={(event) => setQuantity(clamp(Number(event.target.value)))}
          className="w-16 text-center tabular-nums"
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label={t('quantityMore', { name })}
          disabled={disabled || quantity >= max}
          onClick={() => setQuantity((value) => clamp(value + 1))}
        >
          <Plus />
        </Button>
      </div>
      <div className="flex flex-col gap-2 sm:flex-row">
        <Button
          type="button"
          size="lg"
          disabled={disabled || pending || tooFewStems}
          onClick={() => {
            const updating = saved;
            if (save()) toast.success(t(updating ? 'updated' : 'added'));
          }}
        >
          <ShoppingBag />
          {saved ? t('updateOrder') : t('addToOrder')}
        </Button>
        <Button
          type="button"
          size="lg"
          variant="outline"
          disabled={disabled || pending || tooFewStems}
          onClick={() => {
            if (save()) router.push(checkoutHref);
          }}
        >
          <Zap />
          {t('orderNow')}
        </Button>
      </div>
    </div>
  );
}
