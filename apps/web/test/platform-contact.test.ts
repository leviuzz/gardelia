import { afterEach, describe, expect, it, vi } from 'vitest';
import { serverEnvSchema } from '@/lib/env';

/** Variabili minime perché la configurazione del server sia valida. */
const BASE_ENV = {
  APP_URL: 'http://localhost:3000',
  BETTER_AUTH_SECRET: 'x'.repeat(32),
  DATABASE_URL: 'postgresql://floral_app@localhost/floral',
};

/** WhatsApp della piattaforma per i crediti delle immagini AI (fase di prova, D-29). */
describe('PLATFORM_WHATSAPP', () => {
  it('è facoltativo: vuoto conta come assente', () => {
    expect(serverEnvSchema.parse(BASE_ENV).PLATFORM_WHATSAPP).toBeUndefined();
    expect(
      serverEnvSchema.parse({ ...BASE_ENV, PLATFORM_WHATSAPP: '  ' }).PLATFORM_WHATSAPP,
    ).toBeUndefined();
  });

  it('si incolla com’è: spazi, trattini e parentesi si tolgono', () => {
    expect(
      serverEnvSchema.parse({ ...BASE_ENV, PLATFORM_WHATSAPP: ' +52 (449) 555-0142 ' })
        .PLATFORM_WHATSAPP,
    ).toBe('+524495550142');
  });

  it('senza il prefisso del paese è un errore di configurazione', () => {
    const result = serverEnvSchema.safeParse({ ...BASE_ENV, PLATFORM_WHATSAPP: '449 555 0142' });
    expect(result.success).toBe(false);
    expect(result.error?.issues.map((issue) => issue.path.join('.'))).toContain(
      'PLATFORM_WHATSAPP',
    );
  });
});

/** «Scrivi a Gardelia» (fiorerie sospese, ADR-099) e i crediti: il WhatsApp della piattaforma. */
describe('platformWhatsappLink', () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function linkWith(phone: string, text: string): Promise<string | null> {
    for (const [name, value] of Object.entries(BASE_ENV)) vi.stubEnv(name, value);
    vi.stubEnv('PLATFORM_WHATSAPP', phone);
    // La configurazione si legge una volta per modulo: un modulo nuovo per ogni numero.
    vi.resetModules();
    const { platformWhatsappLink } = await import('@/lib/platform-contact');
    return platformWhatsappLink(text);
  }

  it('il numero configurato con il messaggio già scritto', async () => {
    expect(await linkWith('+52 449 000 0000', 'Hola, mi florería está suspendida')).toBe(
      'https://wa.me/524490000000?text=Hola%2C%20mi%20florer%C3%ADa%20est%C3%A1%20suspendida',
    );
  });

  it('senza numero niente link: la pagina lo dice senza WhatsApp', async () => {
    expect(await linkWith('', 'Hola')).toBeNull();
  });
});
