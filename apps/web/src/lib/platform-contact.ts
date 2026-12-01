import 'server-only';
import { getTranslations } from 'next-intl/server';
import { getMailer } from '@floral/core';
import type { PlatformShopMailDeps } from '@floral/core/admin';
import { DEFAULT_LOCALE, whatsappLink } from '@floral/domain';
import { serverEnv } from './env';
import { appRoutes } from './routes';

/**
 * Il WhatsApp della piattaforma (`PLATFORM_WHATSAPP`) con il messaggio già scritto: «Scrivi a
 * Gardelia» delle fiorerie sospese, i crediti delle immagini e dell'assistente; null se il numero
 * non è configurato (la pagina lo dice senza link).
 */
export function platformWhatsappLink(text: string): string | null {
  const phone = serverEnv().PLATFORM_WHATSAPP;
  return phone ? whatsappLink(phone, text) : null;
}

/**
 * Link WhatsApp della piattaforma per comprare crediti (immagini AI nella fase di prova, D-29;
 * Asistente de plantas, ADR-085), con il messaggio già scritto; null se il numero non è
 * configurato.
 */
export function aiCreditsWhatsappLink(text: string): string | null {
  return platformWhatsappLink(text);
}

/**
 * Le email ai titolari dopo una sospensione o una riattivazione dal pannello (ADR-099): il mailer,
 * dove si entra (la scelta della fioreria) e «Escríbenos» verso il WhatsApp della piattaforma, con
 * il messaggio nella lingua del mercato come le email (es-MX).
 */
export async function platformShopMailDeps(): Promise<PlatformShopMailDeps> {
  const env = serverEnv();
  // Lo stesso messaggio di «Scrivi a Gardelia» in `/app`, ma sempre nella lingua del mercato.
  const t = await getTranslations({ locale: DEFAULT_LOCALE, namespace: 'onboarding.suspended' });
  return {
    mailer: getMailer(),
    appUrl: `${env.APP_URL.replace(/\/+$/, '')}${appRoutes.home}`,
    contactUrl: platformWhatsappLink(t('whatsappText')),
  };
}
