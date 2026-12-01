/**
 * La copertina di un disegno del Diseñador (ADR-098, PROPOSTO): l'immagine che lo rappresenta
 * nell'elenco dei disegni e che entra nei preventivi e negli ordini creati dal disegno.
 *
 * - **Automatica** (nessuna scelta): la foto vera del ramo, se c'è; se no l'ultima immagine
 *   riuscita della composizione di oggi; se no nessuna.
 * - **Scelta dal fiorista:** la foto vera, o un'immagine della composizione di oggi. Un'immagine di
 *   una composizione di prima non vale più (i fiori sono cambiati): la copertina torna automatica,
 *   senza scrivere niente (si decide leggendo).
 */
import { z } from 'zod';
import type { BouquetPreviewSpec } from './ai';
import { toTrimmedString } from './validation';

export const DESIGN_COVER_KINDS = ['PHOTO', 'AI'] as const;
export type DesignCoverKind = (typeof DESIGN_COVER_KINDS)[number];

/** Le versioni mostrate in «Tutte le versioni»: le più nuove. */
export const DESIGN_VERSIONS_LIMIT = 30;

/** La scelta salvata sul disegno: nessuna = automatica. */
export interface DesignCoverChoice {
  readonly kind: DesignCoverKind | null;
  readonly jobId: string | null;
}

/** Le immagini che possono fare da copertina adesso. */
export interface DesignCoverCandidates {
  /** La foto vera attiva del disegno. */
  readonly photoId: string | null;
  /** Le immagini riuscite della composizione di oggi, dalla più nuova. */
  readonly currentJobIds: readonly string[];
}

export type DesignCover =
  | { readonly kind: 'PHOTO'; readonly photoId: string; readonly automatic: boolean }
  | { readonly kind: 'AI'; readonly jobId: string; readonly automatic: boolean };

/**
 * Cosa rende un'immagine «della composizione di oggi»: gli articoli con le quantità e i colori,
 * lo stile e la misura. Non il generatore, la versione del prompt, lo stile di «Mis ramos», i
 * ritagli o i nomi: cambiandoli i fiori sono gli stessi, quindi la copertina scelta resta. Uguale
 * per la descrizione salvata in un'immagine e per quella del disegno di adesso.
 */
export function designCompositionKey(
  spec: Pick<BouquetPreviewSpec, 'components' | 'style' | 'size'>,
): string {
  const components = spec.components
    .map((component) => [
      component.catalogItemId,
      component.role,
      component.quantity,
      [...component.colors].sort(),
    ])
    .sort((a, b) => `${a[0]}:${a[1]}`.localeCompare(`${b[0]}:${b[1]}`));
  return JSON.stringify({ style: spec.style ?? null, size: spec.size ?? null, components });
}

/** La scelta salvata (testo del database) se è `PHOTO` o `AI`, se no null (automatica). */
export function toDesignCoverKind(value: unknown): DesignCoverKind | null {
  return DESIGN_COVER_KINDS.find((kind) => kind === value) ?? null;
}

/** La copertina da mostrare (o null: nessuna immagine). */
export function designCover(
  choice: DesignCoverChoice,
  candidates: DesignCoverCandidates,
): DesignCover | null {
  if (choice.kind === 'PHOTO' && candidates.photoId) {
    return { kind: 'PHOTO', photoId: candidates.photoId, automatic: false };
  }
  if (choice.kind === 'AI' && choice.jobId && candidates.currentJobIds.includes(choice.jobId)) {
    return { kind: 'AI', jobId: choice.jobId, automatic: false };
  }
  if (candidates.photoId) return { kind: 'PHOTO', photoId: candidates.photoId, automatic: true };
  const latest = candidates.currentJobIds[0];
  return latest ? { kind: 'AI', jobId: latest, automatic: true } : null;
}

/**
 * «Usa come copertina» e «Torna automatica»: `AUTO` toglie la scelta, `PHOTO` vuole la foto vera,
 * `AI` vuole l'immagine (il servizio controlla che sia della composizione di oggi).
 */
export const designCoverSchema = z
  .object({
    kind: z.preprocess(
      toTrimmedString,
      z.enum(['AUTO', ...DESIGN_COVER_KINDS], { error: 'invalid_option' }),
    ),
    jobId: z.preprocess(
      (value) => (toTrimmedString(value) === '' ? null : toTrimmedString(value)),
      z.uuid({ error: 'invalid_option' }).nullable(),
    ),
  })
  .superRefine((value, ctx) => {
    if (value.kind === 'AI' && !value.jobId) {
      ctx.addIssue({ code: 'custom', path: ['jobId'], message: 'required' });
    }
  })
  .transform((value) => ({
    kind: value.kind === 'AUTO' ? null : value.kind,
    jobId: value.kind === 'AI' ? value.jobId : null,
  }));
export type DesignCoverInput = z.infer<typeof designCoverSchema>;
