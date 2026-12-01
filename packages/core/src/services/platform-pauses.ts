/**
 * Le pause della piattaforma viste da una fioreria (pannello della piattaforma, ADR-099): le
 * immagini con l'IA e l'Asistente de plantas. Serve alle pagine che non leggono già un DTO con
 * `paused`: per esempio i ritagli delle foto del catalogo, che aspettano la ripresa delle immagini
 * con l'IA. La riga degli interruttori la legge chiunque; qui nel contesto della fioreria.
 */
import { getDb, withTenantContext } from '@floral/db';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { readPlatformSwitchesTx } from '../platform-switches';

export interface PlatformPausesDto {
  /** Immagini con l'IA in pausa: niente richieste nuove; i lavori in coda aspettano la ripresa. */
  readonly aiImagesPaused: boolean;
  /** Asistente de plantas in pausa: niente consulte nuove; i crediti non cambiano. */
  readonly plantAssistantPaused: boolean;
}

/** Le pause in corso, per i messaggi delle pagine della fioreria (tutta la squadra). */
export async function getPlatformPauses(ctx: TenantContext): Promise<PlatformPausesDto> {
  requirePermission(ctx, 'tenant:read');
  const switches = await withTenantContext(getDb(), ctx, readPlatformSwitchesTx);
  return {
    aiImagesPaused: switches.aiImagesPaused,
    plantAssistantPaused: switches.plantAssistantPaused,
  };
}
