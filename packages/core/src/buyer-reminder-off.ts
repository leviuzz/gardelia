/**
 * «Ya no quiero este recordatorio» (M8-1, ADR-094): ogni promemoria di una data speciale porta un
 * link personale che spegne il promemoria di quella data (non la cancella: resta in «Mis fechas
 * especiales»). Il link contiene la persona e la data, firmati dal server (HMAC con una chiave
 * derivata dal segreto dell'app, uno scopo suo): nessuno ne costruisce uno per un'altra persona o
 * un'altra data, e non scade (deve valere anche da un'email vecchia).
 *
 * Chi apre il link può non avere una sessione: persona e data vengono SOLO dal link verificato, e i
 * dati si leggono e scrivono nel contesto di quella persona (RLS per utente), mai con un contesto di
 * sistema. La pagina mostra solo il tipo e il giorno della data (mai l'email).
 */
import { getDb, withUserContext } from '@floral/db';
import type { OccasionType } from '@floral/domain';
import { logger } from './logger';
import { readIdPair, signIdPair } from './signed-ids';

const TOKEN_CONTEXT = 'gardelia:buyer-reminder-off:v1';

/** Link personale (64 caratteri URL-safe): persona + data + firma. */
export function createBuyerReminderOffToken(
  secret: string,
  ids: { readonly userId: string; readonly occasionId: string },
): string {
  return signIdPair(secret, TOKEN_CONTEXT, ids.userId, ids.occasionId);
}

/** Persona e data di un link valido, o null (formato sbagliato o firma che non torna). */
export function readBuyerReminderOffToken(
  secret: string,
  token: unknown,
): { readonly userId: string; readonly occasionId: string } | null {
  const ids = readIdPair(secret, TOKEN_CONTEXT, token);
  return ids ? { userId: ids[0], occasionId: ids[1] } : null;
}

/** Indirizzi pubblici del link: pagina con conferma e «no» con un clic (RFC 8058). */
export function buyerReminderOffUrls(appUrl: string, token: string) {
  const base = appUrl.replace(/\/+$/, '');
  return {
    page: `${base}/recordatorios/${token}`,
    oneClick: `${base}/api/recordatorios/${token}`,
  } as const;
}

export interface BuyerReminderOffInfo {
  readonly occasion: {
    readonly type: OccasionType;
    readonly label: string | null;
    readonly personName: string | null;
    readonly month: number;
    readonly day: number;
  };
  /** true se il promemoria di questa data è ancora acceso. */
  readonly remind: boolean;
}

/** Cosa mostra la pagina del link; null se il link non vale o la data non c'è più. */
export async function describeBuyerReminderOff(
  secret: string,
  token: unknown,
): Promise<BuyerReminderOffInfo | null> {
  const ids = readBuyerReminderOffToken(secret, token);
  if (!ids) return null;
  return withUserContext(getDb(), ids.userId, async (tx) => {
    const occasion = await tx.buyerOccasion.findFirst({
      where: { id: ids.occasionId, userId: ids.userId },
      select: { type: true, label: true, personName: true, month: true, day: true, remind: true },
    });
    if (!occasion) return null;
    const { remind, ...rest } = occasion;
    return { occasion: rest, remind };
  });
}

/**
 * Spegne il promemoria della data del link (idempotente: un secondo clic non cambia nulla). La
 * data resta, con il promemoria spento: la persona lo riaccende in «Mis fechas especiales».
 */
export async function turnOffBuyerReminder(
  secret: string,
  token: unknown,
): Promise<BuyerReminderOffInfo | null> {
  const ids = readBuyerReminderOffToken(secret, token);
  if (!ids) return null;
  return withUserContext(getDb(), ids.userId, async (tx) => {
    const occasion = await tx.buyerOccasion.findFirst({
      where: { id: ids.occasionId, userId: ids.userId },
      select: { type: true, label: true, personName: true, month: true, day: true, remind: true },
    });
    if (!occasion) return null;
    const { remind, ...rest } = occasion;
    if (remind) {
      await tx.buyerOccasion.updateMany({
        where: { id: ids.occasionId, userId: ids.userId },
        data: { remind: false },
      });
      logger.info({ occasionId: ids.occasionId }, 'promemoria di una data speciale spento');
    }
    return { occasion: rest, remind: false };
  });
}
