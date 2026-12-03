/**
 * Gli interruttori globali della piattaforma (ADR-099): la pausa delle immagini con l'IA (quella
 * dell'assistente delle piante è uscita con ADR-104). Una riga sola (`PlatformSettings`, id = 1) che la legge chiunque, in
 * qualunque contesto; nessuna riga = niente in pausa. Si scrivono solo dalla piattaforma
 * (`setPlatformSwitchTx`, CLI e pannello), con il registro.
 */
import type { TransactionClient } from '@floral/db';
import type { PlatformSwitch } from '@floral/domain';

export interface PlatformSwitchesDto {
  readonly aiImagesPaused: boolean;
  /** Ultimo cambio; null = mai cambiati. */
  readonly updatedAt: Date | null;
}

/** La colonna di ogni interruttore. */
export const PLATFORM_SWITCH_FIELDS = {
  AI_IMAGES: 'aiImagesPaused',
} as const satisfies Record<PlatformSwitch, keyof Omit<PlatformSwitchesDto, 'updatedAt'>>;

/** Gli interruttori, nella transazione già aperta (qualunque contesto: la riga la legge chiunque). */
export async function readPlatformSwitchesTx(tx: TransactionClient): Promise<PlatformSwitchesDto> {
  const row = await tx.platformSettings.findUnique({
    where: { id: 1 },
    select: { aiImagesPaused: true, updatedAt: true },
  });
  return {
    aiImagesPaused: row?.aiImagesPaused ?? false,
    updatedAt: row?.updatedAt ?? null,
  };
}
