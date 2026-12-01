'use client';

import { BookmarkCheck, LoaderCircle, RotateCcw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import type { ActionState } from '@/lib/action-state';
import { useToastActionState } from '@/lib/use-action-toast';

type Action = (prev: ActionState, formData: FormData) => Promise<ActionState>;

/** La copertina (ADR-098) per un'immagine del disegno: la foto vera o un'immagine dell'IA. */
export interface CoverControlData {
  /** Questa immagine è la copertina adesso. */
  readonly isCover: boolean;
  /** …e lo è da sola (la foto vera, o l'ultima immagine dei fiori di adesso). */
  readonly automatic: boolean;
  /** «Usa come copertina»; null se non si può (immagine di prima, disegno archiviato). */
  readonly choose: Action | null;
  /** «Torna automatica», sulla copertina scelta. */
  readonly reset: Action | null;
}

const noAction: Action = async (prev) => prev;

/** Il segno «Copertina» e i pulsanti per sceglierla o tornare a quella automatica. */
export function CoverControl({ data }: { readonly data: CoverControlData }) {
  const t = useTranslations('builder.cover');
  const [, chooseAction, choosing] = useToastActionState(data.choose ?? noAction);
  const [, resetAction, resetting] = useToastActionState(data.reset ?? noAction);
  const canChoose = !data.isCover && data.choose !== null;
  const canReset = data.isCover && !data.automatic && data.reset !== null;
  if (!data.isCover && !canChoose) return null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      {data.isCover ? (
        <Badge variant="success">
          <BookmarkCheck aria-hidden="true" />
          {data.automatic ? t('badgeAuto') : t('badge')}
        </Badge>
      ) : null}
      {canChoose ? (
        <form action={chooseAction}>
          <Button
            type="submit"
            variant="outline"
            size="sm"
            disabled={choosing}
            aria-busy={choosing}
          >
            {choosing ? (
              <LoaderCircle className="animate-spin" aria-hidden="true" />
            ) : (
              <BookmarkCheck aria-hidden="true" />
            )}
            {t('use')}
          </Button>
        </form>
      ) : null}
      {canReset ? (
        <form action={resetAction}>
          <Button
            type="submit"
            variant="ghost"
            size="sm"
            disabled={resetting}
            aria-busy={resetting}
          >
            <RotateCcw aria-hidden="true" />
            {t('reset')}
          </Button>
        </form>
      ) : null}
    </div>
  );
}
