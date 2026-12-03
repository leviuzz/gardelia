import 'server-only';
import { PawPrint } from 'lucide-react';
import type { getTranslations } from 'next-intl/server';
import type { PlantSpeciesDto } from '@floral/core';
import { Alert, AlertDescription } from '@/components/ui/alert';

type Translator = Awaited<ReturnType<typeof getTranslations>>;

/**
 * Luce, acqua, umidità e l'avviso per cani e gatti di una pianta della nostra lista: SOLO dai
 * nostri dati (`CanonicalFlower.care`, con la fonte), mai inventati. Niente se mancano.
 */
export function PlantCareFacts({
  species,
  t,
}: {
  readonly species: PlantSpeciesDto;
  readonly t: Translator;
}) {
  const care = species.care;
  if (!care) return null;
  const toxicity = [
    t(`plantCare.toxicity.${care.petToxicity}`),
    care.toxicitySource ? t('plantCare.toxicity.sourceASPCA') : t('plantCare.toxicity.noSource'),
    care.reviewed ? null : t('plantCare.toxicity.unreviewed'),
  ]
    .filter(Boolean)
    .join(' ');
  return (
    <div className="grid gap-3">
      <div className="grid gap-1.5 rounded-xl bg-muted/50 p-3 text-sm">
        <p className="text-xs font-medium text-muted-foreground">{t('plantCare.title')}</p>
        <dl className="grid gap-1">
          <div className="sm:flex sm:gap-2">
            <dt className="font-medium">{t('plantCare.labels.light')}</dt>
            <dd>{t(`plantCare.light.${care.light}`)}</dd>
          </div>
          <div className="sm:flex sm:gap-2">
            <dt className="font-medium">{t('plantCare.labels.watering')}</dt>
            <dd>{t(`plantCare.watering.${care.watering}`)}</dd>
          </div>
          <div className="sm:flex sm:gap-2">
            <dt className="font-medium">{t('plantCare.labels.humidity')}</dt>
            <dd>{t(`plantCare.humidity.${care.humidity}`)}</dd>
          </div>
        </dl>
      </div>
      <Alert
        variant={
          care.petToxicity === 'NON_TOXIC'
            ? 'success'
            : care.petToxicity === 'VARIES'
              ? 'info'
              : 'warning'
        }
        data-testid="plant-toxicity"
      >
        <PawPrint aria-hidden="true" />
        <AlertDescription>{toxicity}</AlertDescription>
      </Alert>
    </div>
  );
}
