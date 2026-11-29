/**
 * I colori che sceglie chi compra (marketplace M2-1, ADR-091): sulle righe della ricetta che il
 * fiorista segna «Il cliente sceglie il colore», fra i colori dell'ingrediente (carta, nastro,
 * involto). Senza scelta decide la fioreria; il prezzo non cambia mai.
 *
 * Una scelta si riconosce dall'ingrediente (le ultime 8 cifre del suo ID, il «tag»), non dalla
 * posizione: regge se la ricetta cambia mentre il carrello aspetta (30 giorni) e passa da un tamaño
 * all'altro, che copia la ricetta del principale. Il server rilegge sempre la ricetta di oggi: una
 * scelta che non torna (riga tolta, colore tolto, ingrediente archiviato) vale «sceglie la
 * fioreria», mai un errore.
 */
import { z } from 'zod';
import { CATALOG_COLOR_LABELS, isCatalogColor, type CatalogColor } from './colors';
import type { SupportedLocale } from './i18n';

/** Al massimo 3 righe con il colore a scelta per ricetta (carta, nastro, involto). */
export const COLOR_CHOICE_LIMITS = { linesPerRecipe: 3, tagLength: 8 } as const;

export interface ColorChoice {
  /** Le ultime 8 cifre (esadecimali) dell'ID dell'ingrediente. */
  readonly tag: string;
  readonly color: CatalogColor;
}

const TAG_PATTERN = /^[0-9a-f]{8}$/;

/** Il tag di un ingrediente: le ultime 8 cifre del suo ID (la parte casuale di un UUIDv7). */
export function colorChoiceTag(ingredientId: string): string {
  return ingredientId.replace(/-/g, '').slice(-COLOR_CHOICE_LIMITS.tagLength).toLowerCase();
}

/** I colori conosciuti di un ingrediente, senza doppioni e nell'ordine del catalogo. */
export function knownColors(colors: readonly string[]): CatalogColor[] {
  const seen = new Set<CatalogColor>();
  for (const color of colors) {
    if (isCatalogColor(color)) seen.add(color);
  }
  return [...seen];
}

/** Un ingrediente su cui chi compra può scegliere il colore: attivo, con almeno due colori. */
export function isColorChoiceIngredient(ingredient: {
  readonly status: string;
  readonly colors: readonly string[];
}): boolean {
  return ingredient.status === 'ACTIVE' && knownColors(ingredient.colors).length >= 2;
}

/** Una riga della ricetta con il colore a scelta, come la vede chi compra. */
export interface ColorChoiceLine {
  readonly ingredientId: string;
  readonly tag: string;
  readonly name: string;
  readonly colors: readonly CatalogColor[];
}

/**
 * Le righe della ricetta su cui chi compra sceglie il colore, nell'ordine della ricetta: quelle
 * segnate dal fiorista con un ingrediente valido, al massimo 3.
 */
export function colorChoiceLines(
  lines: readonly {
    readonly customerPicksColor: boolean;
    readonly ingredient: {
      readonly id: string;
      readonly name: string;
      readonly status: string;
      readonly colors: readonly string[];
    };
  }[],
): ColorChoiceLine[] {
  const result: ColorChoiceLine[] = [];
  for (const line of lines) {
    if (!line.customerPicksColor || !isColorChoiceIngredient(line.ingredient)) continue;
    result.push({
      ingredientId: line.ingredient.id,
      tag: colorChoiceTag(line.ingredient.id),
      name: line.ingredient.name,
      colors: knownColors(line.ingredient.colors),
    });
    if (result.length === COLOR_CHOICE_LIMITS.linesPerRecipe) break;
  }
  return result;
}

/**
 * Le scelte valide per le righe di oggi, per ingrediente: un tag sconosciuto o un colore che
 * l'ingrediente non ha più si scarta (sceglie la fioreria); per tag vale la prima scelta.
 */
export function resolveColorChoices(
  lines: readonly ColorChoiceLine[],
  requested: readonly ColorChoice[],
): Map<string, CatalogColor> {
  const chosen = new Map<string, CatalogColor>();
  for (const choice of requested) {
    const line = lines.find((candidate) => candidate.tag === choice.tag);
    if (!line || chosen.has(line.ingredientId) || !line.colors.includes(choice.color)) continue;
    chosen.set(line.ingredientId, choice.color);
  }
  return chosen;
}

/** Le scelte nell'ordine delle righe (quelle di cui chi compra ha scelto il colore). */
export function chosenColorList(
  lines: readonly ColorChoiceLine[],
  chosen: ReadonlyMap<string, CatalogColor>,
): ColorChoice[] {
  return lines.flatMap((line) => {
    const color = chosen.get(line.ingredientId);
    return color ? [{ tag: line.tag, color }] : [];
  });
}

/** «Papel coreano (rosa), Listón (blanco)» nella lingua data (quella del mercato). */
export function colorChoicesText(
  choices: readonly { readonly name: string; readonly color: CatalogColor }[],
  locale: SupportedLocale,
): string {
  return choices
    .map(
      (choice) =>
        `${choice.name} (${CATALOG_COLOR_LABELS[locale][choice.color].toLocaleLowerCase(locale)})`,
    )
    .join(', ');
}

/** Una scelta valida (tag di 8 cifre esadecimali, colore del vocabolario), o null. */
function validChoice(tag: unknown, color: unknown): ColorChoice | null {
  if (typeof tag !== 'string' || typeof color !== 'string') return null;
  return TAG_PATTERN.test(tag) && isCatalogColor(color) ? { tag, color } : null;
}

/** Le scelte valide, senza tag ripetuti (vale la prima), al massimo 3. */
function collectChoices(candidates: Iterable<ColorChoice | null>): ColorChoice[] {
  const choices: ColorChoice[] = [];
  const seen = new Set<string>();
  for (const choice of candidates) {
    if (!choice || seen.has(choice.tag)) continue;
    seen.add(choice.tag);
    choices.push(choice);
    if (choices.length === COLOR_CHOICE_LIMITS.linesPerRecipe) break;
  }
  return choices;
}

/**
 * Le scelte scritte nel carrello e nei moduli: `<tag><colore>_<tag><colore>` (solo caratteri che il
 * cookie non trasforma). Le parti sbagliate e i tag ripetuti si scartano; al massimo 3.
 */
export function parseColorChoices(raw: unknown): ColorChoice[] {
  if (typeof raw !== 'string' || raw === '') return [];
  return collectChoices(
    raw
      .split('_')
      .map((part) =>
        validChoice(
          part.slice(0, COLOR_CHOICE_LIMITS.tagLength),
          part.slice(COLOR_CHOICE_LIMITS.tagLength),
        ),
      ),
  );
}

/**
 * Il contrario di `parseColorChoices` (stringa vuota senza scelte). Scrive solo le scelte valide:
 * il risultato non contiene mai i caratteri che separano righe e pezzi del carrello.
 */
export function formatColorChoices(choices: readonly ColorChoice[]): string {
  return collectChoices(choices.map((choice) => validChoice(choice.tag, choice.color)))
    .map((choice) => `${choice.tag}${choice.color}`)
    .join('_');
}

/**
 * Le scelte di una riga d'ordine: dal campo del modulo (testo) o già come elenco (dal server, es.
 * «Pedir de nuevo»). Mai un errore: quello che non vale si scarta e decide la fioreria.
 */
export const colorChoicesField = z.preprocess(
  (value): ColorChoice[] =>
    Array.isArray(value)
      ? collectChoices(
          value.map((item) =>
            typeof item === 'object' && item !== null
              ? validChoice((item as { tag?: unknown }).tag, (item as { color?: unknown }).color)
              : null,
          ),
        )
      : parseColorChoices(value),
  z.custom<ColorChoice[]>((value) => Array.isArray(value)),
);

/**
 * Perché una riga della ricetta non può avere «Il cliente sceglie il colore»: l'ingrediente deve
 * essere attivo con almeno due colori, e le righe con la scelta sono al massimo 3 per ricetta
 * (`othersPicking` = le altre righe che ce l'hanno già). Null se si può.
 */
export function colorChoiceLineProblem(
  ingredient: { readonly status: string; readonly colors: readonly string[] },
  othersPicking: number,
): 'recipe_color_needs_colors' | 'recipe_color_choices_full' | null {
  if (!isColorChoiceIngredient(ingredient)) return 'recipe_color_needs_colors';
  if (othersPicking >= COLOR_CHOICE_LIMITS.linesPerRecipe) return 'recipe_color_choices_full';
  return null;
}
