import 'server-only';
import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { cache } from 'react';
import {
  resolvePlatformAccess,
  type PlatformAccess,
  type PlatformContext,
} from '@floral/core/admin';
import { getRequestMeta } from './request-meta';
import { platformRoutes } from './routes';
import { requireUser } from './session';

/**
 * Il pannello della piattaforma (ADR-099): chi entra, una volta per richiesta. Senza sessione si va
 * all'accesso; poi `resolvePlatformAccess` decide: l'amministratore con la verifica in due passaggi
 * (`admin`, con il contesto), l'amministratore senza (`needs_two_factor`: la panoramica spiega come
 * attivarla) o chiunque altro (`denied`, con l'evento di sicurezza già scritto).
 */
export const getPlatformAccess = cache(async (): Promise<PlatformAccess> => {
  const user = await requireUser(platformRoutes.home);
  const meta = await getRequestMeta();
  return resolvePlatformAccess({
    userId: user.id,
    requestId: meta.requestId ?? null,
    ip: meta.ipAddress ?? null,
  });
});

/**
 * Il contesto del pannello: da chiamare in OGNI pagina (tranne la panoramica, che usa
 * `getPlatformAccess`) e in ogni server action, perché il layout non protegge. Chi non è
 * l'amministratore riceve 404 (mai 403: il pannello non si rivela); senza la verifica in due
 * passaggi si torna alla panoramica, che spiega come attivarla. È l'unico modo di avere un
 * `PlatformContext` nel web.
 */
export async function getPlatformContext(): Promise<PlatformContext> {
  const access = await getPlatformAccess();
  if (access.kind === 'denied') notFound();
  if (access.kind === 'needs_two_factor') redirect(platformRoutes.home);
  return access.ctx;
}

/**
 * Il titolo di una pagina del pannello (`generateMetadata`), solo a chi può entrare: per gli altri
 * la pagina non esiste (404), e nemmeno il titolo della scheda del browser dice cos'è. L'accesso è
 * lo stesso della pagina (una sola lettura e un solo evento per richiesta).
 */
export async function platformMetadata(titleKey: string): Promise<Metadata> {
  const access = await getPlatformAccess();
  if (access.kind === 'denied') return {};
  const t = await getTranslations();
  return { title: t(titleKey) };
}
