import { describe, expect, it } from 'vitest';
import {
  CATALOG_COLORS,
  CATALOG_COLOR_LABELS,
  COLOR_CHOICE_LIMITS,
  SUPPORTED_LOCALES,
  chosenColorList,
  colorChoiceLineProblem,
  colorChoiceLines,
  colorChoiceTag,
  colorChoicesText,
  formatColorChoices,
  isColorChoiceIngredient,
  parseColorChoices,
  resolveColorChoices,
} from '../src/index';

/** I colori che sceglie chi compra (marketplace M2-1, ADR-091). */

const paperId = '0192f5c1-6b2f-7000-8000-00000000a0b1';
const ribbonId = '0192f5c1-6b2f-7000-8000-00000000c0d2';
const roseId = '0192f5c1-6b2f-7000-8000-00000000e0f3';

const recipe = [
  {
    customerPicksColor: false,
    ingredient: { id: roseId, name: 'Rosa roja', status: 'ACTIVE', colors: ['red', 'pink'] },
  },
  {
    customerPicksColor: true,
    ingredient: {
      id: paperId,
      name: 'Papel coreano',
      status: 'ACTIVE',
      colors: ['pink', 'white', 'pink', 'nonexistent'],
    },
  },
  {
    customerPicksColor: true,
    ingredient: { id: ribbonId, name: 'Listón', status: 'ACTIVE', colors: ['white', 'gold'] },
  },
];

describe('colori a scelta di chi compra', () => {
  it('il tag è fatto delle ultime 8 cifre dell’ID dell’ingrediente', () => {
    expect(colorChoiceTag(paperId)).toBe('0000a0b1');
    expect(colorChoiceTag(paperId.toUpperCase())).toBe('0000a0b1');
  });

  it('un ingrediente permette la scelta se è attivo e ha almeno due colori conosciuti', () => {
    expect(isColorChoiceIngredient({ status: 'ACTIVE', colors: ['pink', 'white'] })).toBe(true);
    expect(isColorChoiceIngredient({ status: 'ACTIVE', colors: ['pink', 'pink'] })).toBe(false);
    expect(isColorChoiceIngredient({ status: 'ACTIVE', colors: ['pink', 'viola'] })).toBe(false);
    expect(isColorChoiceIngredient({ status: 'ARCHIVED', colors: ['pink', 'white'] })).toBe(false);
  });

  it('la regola della casella: due colori, al massimo 3 righe per ricetta', () => {
    const ok = { status: 'ACTIVE', colors: ['pink', 'white'] };
    expect(colorChoiceLineProblem(ok, 0)).toBeNull();
    expect(colorChoiceLineProblem(ok, COLOR_CHOICE_LIMITS.linesPerRecipe - 1)).toBeNull();
    expect(colorChoiceLineProblem(ok, COLOR_CHOICE_LIMITS.linesPerRecipe)).toBe(
      'recipe_color_choices_full',
    );
    expect(colorChoiceLineProblem({ status: 'ACTIVE', colors: ['pink'] }, 0)).toBe(
      'recipe_color_needs_colors',
    );
  });

  it('le righe della scelta: solo quelle segnate e valide, nell’ordine, colori senza doppioni', () => {
    const lines = colorChoiceLines(recipe);
    expect(lines).toEqual([
      { ingredientId: paperId, tag: '0000a0b1', name: 'Papel coreano', colors: ['pink', 'white'] },
      { ingredientId: ribbonId, tag: '0000c0d2', name: 'Listón', colors: ['white', 'gold'] },
    ]);
    // Un ingrediente archiviato o con un colore solo non offre la scelta.
    expect(
      colorChoiceLines([
        { ...recipe[1]!, ingredient: { ...recipe[1]!.ingredient, status: 'ARCHIVED' } },
        { ...recipe[2]!, ingredient: { ...recipe[2]!.ingredient, colors: ['white'] } },
      ]),
    ).toEqual([]);
    // Mai più di 3, anche se il database ne avesse di più.
    const many = Array.from({ length: 5 }, (_, index) => ({
      customerPicksColor: true,
      ingredient: {
        id: `0192f5c1-6b2f-7000-8000-00000000000${index}`,
        name: `Cinta ${index}`,
        status: 'ACTIVE',
        colors: ['pink', 'white'],
      },
    }));
    expect(colorChoiceLines(many)).toHaveLength(COLOR_CHOICE_LIMITS.linesPerRecipe);
  });

  it('le scelte valgono solo per le righe e i colori di oggi: il resto decide la fioreria', () => {
    const lines = colorChoiceLines(recipe);
    const chosen = resolveColorChoices(lines, [
      { tag: '0000c0d2', color: 'gold' },
      // Il colore che la carta non ha più.
      { tag: '0000a0b1', color: 'red' },
      // Un ingrediente tolto dalla ricetta (o che non permette la scelta).
      { tag: colorChoiceTag(roseId), color: 'pink' },
      // Per una riga vale la prima scelta.
      { tag: '0000c0d2', color: 'white' },
    ]);
    expect([...chosen]).toEqual([[ribbonId, 'gold']]);
    // Nell'ordine della ricetta.
    expect(chosenColorList(lines, chosen)).toEqual([{ tag: '0000c0d2', color: 'gold' }]);
  });

  it('il testo della riga nella lingua del mercato, col colore in minuscolo', () => {
    expect(
      colorChoicesText(
        [
          { name: 'Papel coreano', color: 'pink' },
          { name: 'Listón', color: 'white' },
        ],
        'es-MX',
      ),
    ).toBe('Papel coreano (rosa), Listón (blanco)');
    expect(colorChoicesText([{ name: 'Nastro', color: 'gold' }], 'it-IT')).toBe('Nastro (oro)');
    expect(colorChoicesText([], 'es-MX')).toBe('');
  });

  it('lettura e scrittura delle scelte: le parti strane si scartano', () => {
    expect(parseColorChoices('0000a0b1pink_0000c0d2white')).toEqual([
      { tag: '0000a0b1', color: 'pink' },
      { tag: '0000c0d2', color: 'white' },
    ]);
    expect(parseColorChoices(undefined)).toEqual([]);
    expect(parseColorChoices(42)).toEqual([]);
    expect(parseColorChoices('_0000A0B1pink_0000a0b1_0000a0b1PINK')).toEqual([]);
    expect(formatColorChoices([{ tag: '0000a0b1', color: 'pink' }])).toBe('0000a0b1pink');
    expect(formatColorChoices([])).toBe('');
  });

  it('i nomi dei colori ci sono per ogni colore e ogni lingua', () => {
    for (const locale of SUPPORTED_LOCALES) {
      for (const color of CATALOG_COLORS) {
        expect(CATALOG_COLOR_LABELS[locale][color]).toMatch(/\S/);
      }
    }
  });
});
