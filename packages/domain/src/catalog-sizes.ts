/**
 * I tamaños di un prodotto (marketplace M2-1, ADR-091): «Chico $590 · Mediano $890 · Grande $1,290».
 * Ogni tamaño è un prodotto del catalogo collegato al principale (`sizeOfItemId`), con il suo prezzo,
 * la sua ricetta e il suo costo; si chiama «Principale · Tamaño». Non va nel negozio da solo: si
 * ordina se il principale è nel negozio e attivo. Il principale ha il suo nome di tamaño (es.
 * «Chico») finché il gruppo ha almeno un altro tamaño.
 *
 * Regole pure: il database ripete quelle di una riga (CHECK, indice unico del nome per gruppo), i
 * servizi quelle del gruppo (al massimo 5, niente tamaños di un tamaño) con il principale bloccato.
 */
import { z } from 'zod';
import { CATALOG_LIMITS } from './catalog';
import { MAX_AMOUNT_MINOR, type CurrencyCode } from './money';
import { optionalUuidField } from './order';
import { optionalMoneyField, optionalText, requiredText, toTrimmedString } from './validation';

/** I tipi che hanno tamaños: quelli che si vendono a pezzo (non i fiori a stelo, che hanno la quantità). */
export const SIZE_ITEM_TYPES = ['BOUQUET', 'PLANT', 'ACCESSORY'] as const;
export type SizeItemType = (typeof SIZE_ITEM_TYPES)[number];

export function isSizeItemType(type: string): type is SizeItemType {
  return (SIZE_ITEM_TYPES as readonly string[]).includes(type);
}

export const CATALOG_SIZE_LIMITS = {
  /** Prodotti in un gruppo, il principale compreso. */
  group: 5,
  /** Caratteri del nome di un tamaño. */
  label: 40,
} as const;

/** Fra il nome del principale e quello del tamaño, come fra nome e varietà nelle righe d'ordine. */
export const SIZE_NAME_SEPARATOR = ' · ';

/**
 * Il nome di un tamaño nel catalogo: «Ramo Clásico · Mediano» (segue il principale). Non supera mai
 * il limite dei nomi del catalogo: se serve, il nome del principale si accorcia con «…».
 */
export function sizeItemName(mainName: string, label: string): string {
  const main = mainName.trim();
  const size = label.trim();
  const room = CATALOG_LIMITS.name - SIZE_NAME_SEPARATOR.length - size.length;
  const head = main.length <= room ? main : `${main.slice(0, Math.max(room - 1, 1)).trimEnd()}…`;
  return `${head}${SIZE_NAME_SEPARATOR}${size}`;
}

/**
 * Il nome di tamaño che vale per chi compra e nelle righe: quello di un tamaño, o quello del
 * principale finché il gruppo ha tamaños attivi. Con i soli tamaños archiviati il principale torna
 * un prodotto solo, anche se tiene il nome per quando tornano.
 */
export function effectiveSizeLabel(item: {
  readonly sizeLabel: string | null;
  readonly sizeOfItemId: string | null;
  /** I tamaños attivi del gruppo, se il prodotto è un principale. */
  readonly activeSizes: number;
}): string | null {
  if (item.sizeLabel === null) return null;
  if (item.sizeOfItemId !== null) return item.sizeLabel;
  return item.activeSizes > 0 ? item.sizeLabel : null;
}

/**
 * Il nome da mostrare dove conta quale tamaño (righe d'ordine, report, modulo d'ordine): un tamaño
 * ha già il nome completo; il principale di un gruppo con tamaños attivi aggiunge il suo
 * («Ramo Clásico · Chico»).
 */
export function catalogItemDisplayName(item: {
  readonly name: string;
  readonly sizeLabel: string | null;
  readonly sizeOfItemId: string | null;
  readonly activeSizes: number;
}): string {
  if (item.sizeOfItemId !== null) return item.name;
  const label = effectiveSizeLabel(item);
  return label === null ? item.name : sizeItemName(item.name, label);
}

/** Due nomi di tamaño uguali senza badare alle maiuscole (come l'indice unico del database). */
export function sameSizeLabel(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Il nome è già usato nel gruppo (i nomi degli altri prodotti attivi del gruppo). */
export function sizeLabelTaken(labels: readonly (string | null)[], label: string): boolean {
  return labels.some((existing) => existing !== null && sameSizeLabel(existing, label));
}

/** Il gruppo è pieno: `members` conta il principale e i tamaños attivi. */
export function sizeGroupFull(members: number): boolean {
  return members >= CATALOG_SIZE_LIMITS.group;
}

const sizeLabelText = z
  .string({ error: 'required' })
  .trim()
  .min(1, { error: 'required' })
  .max(CATALOG_SIZE_LIMITS.label, { error: 'too_long' });

/** «Aggiungi un tamaño»: copia il prodotto (con il prezzo nuovo) o collega un prodotto che hai già. */
export const CATALOG_SIZE_MODES = ['copy', 'link'] as const;
export type CatalogSizeMode = (typeof CATALOG_SIZE_MODES)[number];

/** Input normalizzato di «Aggiungi un tamaño» (i servizi lo rivalidano). */
export const catalogSizeInputSchema = z.discriminatedUnion('mode', [
  z.object({
    mode: z.literal('copy'),
    label: sizeLabelText,
    /** Il nome di tamaño del principale, se non l'ha ancora (es. «Chico»). */
    mainLabel: sizeLabelText.nullable(),
    priceMinor: z.int().min(0).max(MAX_AMOUNT_MINOR),
  }),
  z.object({
    mode: z.literal('link'),
    label: sizeLabelText,
    mainLabel: sizeLabelText.nullable(),
    existingItemId: z.uuid({ error: 'invalid_option' }),
  }),
]);
export type CatalogSizeInput = z.infer<typeof catalogSizeInputSchema>;

/** Il modulo di «Aggiungi un tamaño». */
export function catalogSizeFormSchema(currency: CurrencyCode) {
  return z
    .object({
      mode: z.preprocess(toTrimmedString, z.enum(CATALOG_SIZE_MODES, { error: 'invalid_option' })),
      label: requiredText(CATALOG_SIZE_LIMITS.label),
      mainLabel: optionalText(CATALOG_SIZE_LIMITS.label),
      price: optionalMoneyField(currency),
      existingItemId: optionalUuidField,
    })
    .superRefine((value, ctx) => {
      if (value.mode === 'copy' && value.price === null) {
        ctx.addIssue({ code: 'custom', path: ['price'], message: 'required' });
      }
      if (value.mode === 'link' && value.existingItemId === null) {
        ctx.addIssue({ code: 'custom', path: ['existingItemId'], message: 'required' });
      }
      if (value.mainLabel !== null && sameSizeLabel(value.mainLabel, value.label)) {
        ctx.addIssue({ code: 'custom', path: ['label'], message: 'size_label_taken' });
      }
    })
    .transform((value): CatalogSizeInput =>
      value.mode === 'copy'
        ? {
            mode: 'copy',
            label: value.label,
            mainLabel: value.mainLabel,
            priceMinor: value.price ?? 0,
          }
        : {
            mode: 'link',
            label: value.label,
            mainLabel: value.mainLabel,
            existingItemId: value.existingItemId ?? '',
          },
    )
    .pipe(catalogSizeInputSchema);
}

/** «Cambia il nome» di un tamaño (o del principale del gruppo). */
export const catalogSizeLabelInputSchema = z.object({ label: sizeLabelText });
export const catalogSizeLabelFormSchema = z
  .object({ label: requiredText(CATALOG_SIZE_LIMITS.label) })
  .pipe(catalogSizeLabelInputSchema);

// -----------------------------------------------------------------------------
// Vetrina: il gruppo come lo vede chi compra
// -----------------------------------------------------------------------------

/** Un tamaño che chi compra può scegliere (il principale compreso). */
export interface SizeOptionRow {
  readonly id: string;
  readonly sizeLabel: string | null;
  readonly priceMinor: number;
  readonly availability: string;
}

const soldOut = (row: SizeOptionRow) => row.availability === 'OUT_OF_STOCK';
const compareText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** I tamaños in ordine di prezzo (poi di nome e di ID, così l'ordine non cambia da sé). */
export function orderSizeOptions<T extends SizeOptionRow>(rows: readonly T[]): T[] {
  return [...rows].sort(
    (a, b) =>
      a.priceMinor - b.priceMinor ||
      compareText((a.sizeLabel ?? '').toLowerCase(), (b.sizeLabel ?? '').toLowerCase()) ||
      compareText(a.id, b.id),
  );
}

/** Il tamaño scelto all'inizio: il primo ordinabile per prezzo (se sono tutti esauriti, il primo). */
export function defaultSizeOption<T extends SizeOptionRow>(rows: readonly T[]): T | null {
  const ordered = orderSizeOptions(rows);
  return ordered.find((row) => !soldOut(row)) ?? ordered[0] ?? null;
}

/**
 * Il tamaño della pagina del prodotto (`?tamano=<id>`): quello chiesto se è del gruppo (anche
 * esaurito: la pagina lo dice), altrimenti quello di default.
 */
export function pickSizeOption<T extends SizeOptionRow>(
  rows: readonly T[],
  requestedId: unknown,
): T | null {
  const requested =
    typeof requestedId === 'string' ? rows.find((row) => row.id === requestedId) : null;
  return requested ?? defaultSizeOption(rows);
}

export interface SizeGroupSummary {
  /** Quanti tamaños si possono scegliere, il principale compreso. */
  readonly count: number;
  /** «Desde $X»: il prezzo più basso fra quelli non esauriti (fra tutti, se sono tutti esauriti). */
  readonly fromMinor: number;
  /** Prezzi diversi fra quelli considerati: con un prezzo solo la scheda mostra il prezzo e basta. */
  readonly priceVaries: boolean;
  /** Il gruppo è esaurito solo se lo sono tutti. */
  readonly soldOut: boolean;
  /** Disponibilità da mostrare sulla scheda: quella del tamaño di default. */
  readonly availability: string;
  readonly defaultId: string;
}

/** La scheda della vetrina di un prodotto con tamaños, o null per un gruppo vuoto. */
export function sizeGroupSummary(rows: readonly SizeOptionRow[]): SizeGroupSummary | null {
  const first = defaultSizeOption(rows);
  if (!first) return null;
  const available = rows.filter((row) => !soldOut(row));
  const considered = available.length > 0 ? available : rows;
  const prices = considered.map((row) => row.priceMinor);
  return {
    count: rows.length,
    fromMinor: Math.min(...prices),
    priceVaries: new Set(prices).size > 1,
    soldOut: available.length === 0,
    availability: first.availability,
    defaultId: first.id,
  };
}

// -----------------------------------------------------------------------------
// La riga dell'ordine
// -----------------------------------------------------------------------------

/**
 * La descrizione di una riga del catalogo: «Ramo Clásico · Mediano — Papel coreano (rosa), Listón
 * (blanco)». Nome da mostrare (con il tamaño), varietà, e i colori scelti da chi compra.
 */
export function catalogLineDescription(input: {
  readonly displayName: string;
  readonly variety: string | null;
  readonly choicesText?: string | null;
}): string {
  const base = input.variety
    ? `${input.displayName}${SIZE_NAME_SEPARATOR}${input.variety}`
    : input.displayName;
  return input.choicesText ? `${base} — ${input.choicesText}` : base;
}
