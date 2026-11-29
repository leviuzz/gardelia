/**
 * Chiavi colore controllate (catalogo, foto, colore di carta e nastro nel Builder).
 * Modulo senza dipendenze (solo un tipo): lo importano catalogo, Builder e foto senza cicli.
 * Le etichette dell'interfaccia sono in `messages/*.json` → `catalog.colors.*`; quelle per il
 * server (`CATALOG_COLOR_LABELS`) sono le stesse, e un test del web le confronta.
 */
import type { SupportedLocale } from './i18n';

export const CATALOG_COLORS = [
  'red',
  'pink',
  'fuchsia',
  'white',
  'cream',
  'yellow',
  'orange',
  'peach',
  'coral',
  'purple',
  'lilac',
  'blue',
  'green',
  'burgundy',
  'multicolor',
  // Carte, vasi e nastri (ADR-030).
  'black',
  'gold',
  'silver',
  'brown',
  'transparent',
] as const;
export type CatalogColor = (typeof CATALOG_COLORS)[number];

/**
 * I nomi dei colori nelle tre lingue, uguali a `catalog.colors.*` dei testi del web. Servono dove il
 * server scrive senza i testi del web, nella lingua del mercato: la riga d'ordine con i colori scelti
 * da chi compra, le email e le esportazioni (marketplace M2-1).
 */
export const CATALOG_COLOR_LABELS: Readonly<
  Record<SupportedLocale, Readonly<Record<CatalogColor, string>>>
> = {
  'es-MX': {
    red: 'Rojo',
    pink: 'Rosa',
    fuchsia: 'Fucsia',
    white: 'Blanco',
    cream: 'Crema',
    yellow: 'Amarillo',
    orange: 'Naranja',
    peach: 'Durazno',
    coral: 'Coral',
    purple: 'Morado',
    lilac: 'Lila',
    blue: 'Azul',
    green: 'Verde',
    burgundy: 'Vino',
    multicolor: 'Multicolor',
    black: 'Negro',
    gold: 'Dorado',
    silver: 'Plateado',
    brown: 'Café',
    transparent: 'Transparente',
  },
  'it-IT': {
    red: 'Rosso',
    pink: 'Rosa',
    fuchsia: 'Fucsia',
    white: 'Bianco',
    cream: 'Crema',
    yellow: 'Giallo',
    orange: 'Arancione',
    peach: 'Pesca',
    coral: 'Corallo',
    purple: 'Viola',
    lilac: 'Lilla',
    blue: 'Blu',
    green: 'Verde',
    burgundy: 'Bordeaux',
    multicolor: 'Multicolore',
    black: 'Nero',
    gold: 'Oro',
    silver: 'Argento',
    brown: 'Marrone',
    transparent: 'Trasparente',
  },
  'en-US': {
    red: 'Red',
    pink: 'Pink',
    fuchsia: 'Fuchsia',
    white: 'White',
    cream: 'Cream',
    yellow: 'Yellow',
    orange: 'Orange',
    peach: 'Peach',
    coral: 'Coral',
    purple: 'Purple',
    lilac: 'Lilac',
    blue: 'Blue',
    green: 'Green',
    burgundy: 'Burgundy',
    multicolor: 'Multicolor',
    black: 'Black',
    gold: 'Gold',
    silver: 'Silver',
    brown: 'Brown',
    transparent: 'Clear',
  },
};

/** Una chiave colore conosciuta (es. letta dal database), per tradurla senza sorprese. */
export function isCatalogColor(value: string): value is CatalogColor {
  return (CATALOG_COLORS as readonly string[]).includes(value);
}

/**
 * Nome del colore (del vocabolario) per il colore medio dei petali di una foto (0–255 per canale).
 * Serve al controllo dei conteggi quando il catalogo non dice il colore del fiore (ADR-034, 23/11):
 * "Fiore 1" senza colore non dice nulla al modello di visione, "Fiore 1" (red) sì. null se il
 * colore è un grigio indistinto.
 */
export function colorNameOf(r: number, g: number, b: number): CatalogColor | null {
  const red = r / 255;
  const green = g / 255;
  const blue = b / 255;
  const max = Math.max(red, green, blue);
  const min = Math.min(red, green, blue);
  const lightness = (max + min) / 2;
  const delta = max - min;
  const saturation = delta === 0 ? 0 : delta / (1 - Math.abs(2 * lightness - 1));
  let hue = 0;
  if (delta > 0) {
    if (max === red) hue = 60 * (((green - blue) / delta) % 6);
    else if (max === green) hue = 60 * ((blue - red) / delta + 2);
    else hue = 60 * ((red - green) / delta + 4);
  }
  if (hue < 0) hue += 360;

  if (lightness >= 0.9 || (saturation < 0.18 && lightness >= 0.7)) {
    return hue >= 35 && hue < 70 && saturation >= 0.3 && lightness < 0.95 ? 'cream' : 'white';
  }
  if (saturation < 0.12) return lightness < 0.2 ? 'black' : null;
  // Rossi (cremisi compreso): rosa se chiari, bordeaux se scuri.
  if (hue >= 340 || hue < 12) {
    if (lightness > 0.7) return 'pink';
    return lightness < 0.28 ? 'burgundy' : 'red';
  }
  if (hue < 40) return lightness > 0.72 ? 'peach' : 'orange';
  if (hue < 68) return saturation < 0.45 && lightness > 0.72 ? 'cream' : 'yellow';
  if (hue < 165) return 'green';
  if (hue < 255) return 'blue';
  if (hue < 290) return lightness > 0.68 ? 'lilac' : 'purple';
  // Magenta: fucsia se pieno e scuro, altrimenti rosa.
  return saturation > 0.55 && lightness < 0.6 ? 'fuchsia' : 'pink';
}
