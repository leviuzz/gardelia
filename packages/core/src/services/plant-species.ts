/**
 * La scheda di cura di una pianta della nostra lista (`CanonicalFlower.care`): luce, acqua, umidità
 * e tossicità per cani e gatti, con la fonte. La legge la vetrina nella pagina di una pianta. La
 * tassonomia è globale (la legge chiunque): niente permessi qui.
 */
import { parsePlantCare, type PlantCare, type SupportedLocale } from '@floral/domain';

type Names = Partial<Record<SupportedLocale, string>>;

function nameIn(names: unknown, locale: SupportedLocale): string {
  const value = (names ?? {}) as Names;
  return value[locale] ?? value['es-MX'] ?? '';
}

export interface PlantSpeciesDto {
  readonly slug: string;
  /** Nella lingua di chi guarda. */
  readonly name: string;
  readonly scientificName: string;
  /** Luce, acqua, umidità e tossicità dai nostri dati (null se mancano). */
  readonly care: PlantCare | null;
}

export interface PlantSpeciesRow {
  readonly id: string;
  readonly slug: string;
  readonly scientificName: string;
  readonly names: unknown;
  readonly care: unknown;
}

export const PLANT_SPECIES_SELECT = {
  id: true,
  slug: true,
  scientificName: true,
  names: true,
  care: true,
} as const;

export function plantSpeciesDto(row: PlantSpeciesRow, locale: SupportedLocale): PlantSpeciesDto {
  return {
    slug: row.slug,
    name: nameIn(row.names, locale),
    scientificName: row.scientificName,
    care: parsePlantCare(row.care),
  };
}
