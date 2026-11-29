/**
 * «Ármalo en ramo» (marketplace M2-2, ADR-091): i fiori a stelo che chi compra vuole confezionati
 * dalla fioreria, con il prezzo e la carta che la fioreria sceglie nelle Impostazioni del negozio.
 * Qui le regole pure: per quali prodotti vale, quanti steli servono, il modulo delle Impostazioni,
 * il colore della carta, il pezzo del carrello e la descrizione della riga nella lingua del mercato.
 *
 * Il prezzo lo decide sempre il server (dalle Impostazioni di quel momento): dal carrello arriva
 * solo «sì, confezionalo» e, se la carta ne ha più d'uno, il colore scelto.
 */
import { z } from 'zod';
import { knownColors } from './color-choices';
import { CATALOG_COLOR_LABELS, isCatalogColor, type CatalogColor } from './colors';
import type { SupportedLocale } from './i18n';
import { MAX_AMOUNT_MINOR, type CurrencyCode } from './money';
import { optionalUuidField } from './order';
import { checkboxField, optionalMoneyField } from './validation';

export const ARRANGE_LIMITS = {
  /** Steli minimi per confezionare i fiori venduti a stelo (i manojos valgono sempre). */
  minStems: 3,
} as const;

/** Solo i fiori sciolti si confezionano: ramos e piante sono già pronti. */
export const ARRANGE_ITEM_TYPES = ['CUT_FLOWER'] as const;

export type ArrangeProblem = 'arrange_not_flowers' | 'arrange_min_stems';

/** Perché questa riga non si può confezionare, o null se si può. */
export function arrangeProblem(
  item: { readonly type: string; readonly saleUnit: string },
  quantity: number,
): ArrangeProblem | null {
  if (!(ARRANGE_ITEM_TYPES as readonly string[]).includes(item.type)) return 'arrange_not_flowers';
  if (item.saleUnit === 'STEM' && quantity < ARRANGE_LIMITS.minStems) return 'arrange_min_stems';
  return null;
}

/** La carta della confezione: un articolo di tipo carta, attivo. */
export function isArrangePaper(item: { readonly type: string; readonly status: string }): boolean {
  return item.type === 'PACKAGING' && item.status === 'ACTIVE';
}

/** I colori fra cui sceglie chi compra: quelli della carta, solo se sono almeno due. */
export function arrangePaperColors(colors: readonly string[]): CatalogColor[] {
  const known = knownColors(colors);
  return known.length >= 2 ? known : [];
}

/** Il colore che vale: quello chiesto se la carta lo ha (e si sceglie), se no decide la fioreria. */
export function resolveArrangeColor(
  requested: CatalogColor | null,
  paperColors: readonly CatalogColor[],
): CatalogColor | null {
  return requested !== null && paperColors.includes(requested) ? requested : null;
}

// -----------------------------------------------------------------------------
// Impostazioni del negozio
// -----------------------------------------------------------------------------

export interface StoreArrangeInput {
  readonly enabled: boolean;
  /** Prezzo per ramo in unità minime (anche 0); obbligatorio se acceso. */
  readonly feeMinor: number | null;
  /** La carta (facoltativa): un articolo di tipo carta della fioreria. */
  readonly paperItemId: string | null;
}

/** Il servizio rivalida sempre quello che arriva. */
export const storeArrangeInputSchema = z
  .object({
    enabled: z.boolean(),
    feeMinor: z.int().min(0).max(MAX_AMOUNT_MINOR).nullable(),
    paperItemId: z.uuid({ error: 'invalid_option' }).nullable(),
  })
  .superRefine((value, ctx) => {
    if (value.enabled && value.feeMinor === null) {
      ctx.addIssue({ code: 'custom', path: ['fee'], message: 'required' });
    }
  });

/** La scheda «Ármalo en ramo» di Impostazioni → Negozio online. */
export function storeArrangeFormSchema(currency: CurrencyCode) {
  return z
    .object({
      enabled: checkboxField(),
      fee: optionalMoneyField(currency),
      paperItemId: optionalUuidField,
    })
    .superRefine((value, ctx) => {
      if (value.enabled && value.fee === null) {
        ctx.addIssue({ code: 'custom', path: ['fee'], message: 'required' });
      }
    })
    .transform((value): StoreArrangeInput => ({
      enabled: value.enabled,
      feeMinor: value.fee,
      paperItemId: value.paperItemId,
    }));
}

// -----------------------------------------------------------------------------
// Carrello e modulo d'ordine
// -----------------------------------------------------------------------------

/** La confezione chiesta su una riga del carrello: il colore della carta, o null (la fioreria). */
export interface CartArrange {
  readonly color: CatalogColor | null;
}

/**
 * Il pezzo del carrello dopo la lettera `a` (`~a` o `~apink`): un colore sconosciuto vale «sceglie
 * la fioreria», mai un errore.
 */
export function parseArrangeSegment(segment: string): CartArrange {
  return { color: isCatalogColor(segment) ? segment : null };
}

export function formatArrangeSegment(arrange: CartArrange): string {
  return `a${arrange.color ?? ''}`;
}

/**
 * Il campo nascosto `arrange.<id>` del modulo d'ordine: vuoto (o assente) = niente confezione,
 * `1` = confezione con la carta che sceglie la fioreria, un colore = confezione con quel colore.
 */
export const arrangeField = z.preprocess(
  (value) => {
    if (Array.isArray(value)) value = value[0];
    if (typeof value !== 'string') return null;
    const trimmed = value.trim();
    if (trimmed === '') return null;
    return { color: isCatalogColor(trimmed) ? trimmed : null };
  },
  z.custom<CartArrange | null>((value) => value === null || typeof value === 'object'),
);

// -----------------------------------------------------------------------------
// La riga dell'ordine
// -----------------------------------------------------------------------------

const ARRANGE_WORDS: Readonly<
  Record<SupportedLocale, { readonly title: string; readonly paper: (color: string) => string }>
> = {
  'es-MX': { title: 'Armado en ramo', paper: (color) => `papel ${color}` },
  'it-IT': { title: 'Confezione a mazzo', paper: (color) => `carta ${color}` },
  'en-US': { title: 'Bouquet arrangement', paper: (color) => `${color} paper` },
};

/** «Armado en ramo · Rosa roja · papel rosa», nella lingua del mercato della fioreria. */
export function arrangeLineDescription(
  input: { readonly flowerName: string; readonly paperColor: CatalogColor | null },
  locale: SupportedLocale,
): string {
  const words = ARRANGE_WORDS[locale];
  const parts = [words.title, input.flowerName];
  if (input.paperColor) {
    parts.push(
      words.paper(CATALOG_COLOR_LABELS[locale][input.paperColor].toLocaleLowerCase(locale)),
    );
  }
  return parts.join(' · ');
}

/** Cosa ricorda la riga della confezione (nella fotografia della riga, `snapshot.arrangement`). */
export interface ArrangementSnapshot {
  /** Il prodotto dei fiori confezionati. */
  readonly forItemId: string;
  readonly paperItemId: string | null;
  readonly paperColor: CatalogColor | null;
}

const arrangementSnapshotSchema = z.object({
  arrangement: z.object({
    forItemId: z.uuid(),
    paperItemId: z.uuid().nullable(),
    paperColor: z.string().nullable(),
  }),
});

/** La confezione di una riga dell'ordine, o null se la riga non è una confezione. */
export function readArrangementSnapshot(snapshot: unknown): ArrangementSnapshot | null {
  const parsed = arrangementSnapshotSchema.safeParse(snapshot);
  if (!parsed.success) return null;
  const { forItemId, paperItemId, paperColor } = parsed.data.arrangement;
  return {
    forItemId,
    paperItemId,
    paperColor: paperColor !== null && isCatalogColor(paperColor) ? paperColor : null,
  };
}
