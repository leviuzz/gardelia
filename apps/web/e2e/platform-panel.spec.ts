import { expect, test, type Locator, type Page } from '@playwright/test';
import { waitForEmail } from './support/mailbox';
import { ownClientHeaders } from './support/network';
import { signUpWithNewShop } from './support/shop';
import { runSystemSql } from './support/sql';
import { totpCode } from './support/totp';
import { enableTwoFactor, wrongTotpCode } from './support/two-factor';

/**
 * Il pannello della piattaforma (ADR-099), tutto il giro su un telefono stretto (320 px).
 *
 * Una persona nuova diventa amministratore della piattaforma: il pannello le chiede prima la
 * verifica in due passaggi, poi si apre (in italiano, come lo usa il founder). Chiunque altro riceve
 * 404. Ogni modifica chiede il codice dell'app: uno sbagliato non cambia niente; con quello giusto
 * pausa e ripresa delle immagini con l'IA, piano e crediti, sospensione e riattivazione di una
 * fioreria (con le email ai titolari) e di una persona; il registro le mostra tutte. Per ultimo il
 * blocco: 5 codici sbagliati in 15 minuti fermano le modifiche, anche con il codice giusto.
 */

const PASSWORD = 'una-clave-segura-123';
const PHONE = { width: 320, height: 760 } as const;

test.use({ viewport: PHONE });

/** L'amministratore creato dalla prova: alla fine torna una persona qualunque. */
let adminEmail: string | null = null;

test.afterAll(() => {
  // Le immagini con l'IA e l'assistente non restano mai in pausa per le altre prove.
  runSystemSql('DELETE FROM "PlatformSettings"');
  // Nessun amministratore di prova resta (anche `platform:bootstrap-admin` in locale lo vuole).
  if (adminEmail) {
    runSystemSql(
      `UPDATE "User" SET "platformRole" = 'NONE' WHERE lower(email) = lower('${adminEmail}')`,
    );
  }
});

/** Apre il dialogo del codice con `trigger`, scrive il codice e conferma con `confirm`. */
async function stepUp(
  page: Page,
  trigger: Locator,
  confirm: string,
  code: string,
  fill?: (dialog: Locator) => Promise<void>,
): Promise<Locator> {
  await trigger.click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  if (fill) await fill(dialog);
  await dialog.getByLabel("Codice dell'app di autenticazione").fill(code);
  await dialog.getByRole('button', { name: confirm, exact: true }).click();
  return dialog;
}

/** A 320 px la pagina non scorre di lato (le schede e le righe lunghe vanno a capo o scorrono dentro). */
async function expectNoSideScroll(page: Page): Promise<void> {
  const width = await page.evaluate(() => document.documentElement.scrollWidth);
  expect(width).toBeLessThanOrEqual(PHONE.width);
}

/** Un codice sbagliato: niente cambia, il dialogo lo dice e si chiude a mano. */
async function wrongCode(page: Page, trigger: Locator, confirm: string, secret: string) {
  const dialog = await stepUp(page, trigger, confirm, wrongTotpCode(secret));
  await expect(dialog.getByText('Codice sbagliato: non è cambiato niente.')).toBeVisible();
  await dialog.getByRole('button', { name: 'Annulla' }).click();
  await expect(dialog).toBeHidden();
}

test('pannello della piattaforma: accesso, interruttori, fiorerie, persone, registro e blocco', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  const stamp = Date.now();
  const adminShop = `Florería Panel ${stamp}`;
  const otherShop = `Florería Vigilada ${stamp}`;

  // ---------------------------------------------------------------------------------------------
  // L'amministratore: prima la verifica in due passaggi, poi il pannello.
  // ---------------------------------------------------------------------------------------------
  const admin = await signUpWithNewShop(page, { name: 'Andrea Plataforma', shopName: adminShop });
  adminEmail = admin.email;
  runSystemSql(
    `UPDATE "User" SET "platformRole" = 'SUPER_ADMIN' WHERE lower(email) = lower('${admin.email}')`,
  );
  await page.goto(`/app/${admin.slug}`);
  await page.getByRole('button', { name: 'Tu cuenta' }).click();
  await page.getByRole('menuitem', { name: 'Panel de la plataforma' }).click();
  await expect(page).toHaveURL(/\/piattaforma$/);
  await expect(
    page.getByRole('heading', { level: 1, name: 'Primero, la verificación en dos pasos' }),
  ).toBeVisible();
  // Senza la verifica le altre pagine del pannello tornano alla spiegazione.
  await page.goto('/piattaforma/fiorerie');
  await expect(page).toHaveURL(/\/piattaforma$/);
  await page.getByRole('link', { name: 'Ir a Seguridad de la cuenta' }).click();
  await expect(page).toHaveURL(/\/seguridad\?volver=%2Fpiattaforma$/);
  const { secret } = await enableTwoFactor(page, PASSWORD);

  // La scelta della fioreria non salta più dritta alla fioreria: in cima c'è il pannello.
  await page.goto('/app');
  await page.getByTestId('platform-panel-entry').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Resumen' })).toBeVisible();
  // Il founder usa il pannello in italiano.
  await page.getByRole('button', { name: 'Italiano' }).click();
  await expect(page.locator('html')).toHaveAttribute('lang', 'it-IT');
  await expect(page.getByRole('heading', { level: 1, name: 'Panoramica' })).toBeVisible();
  // La spesa del mese conta dal primo del mese (mezzanotte UTC), non dal giorno prima.
  const today = new Date();
  const budgetMonth = new Intl.DateTimeFormat('it-IT', {
    day: 'numeric',
    month: 'long',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1)));
  await expect(page.getByText(`Dal ${budgetMonth}, contro il tetto del mese.`)).toBeVisible();
  const tabs = page.getByRole('navigation', { name: 'Sezioni del pannello' });
  await expect(tabs.getByRole('link', { name: 'Panoramica' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  // A 320 px le schede scorrono dentro la loro fascia: la pagina no.
  await expectNoSideScroll(page);
  // Controlli (ADR-100): la coda delle immagini e l'errore di prova. Nelle prove Sentry non c'è:
  // l'errore resta nel log del server, e il pannello lo dice.
  const queueCard = page.getByTestId('overview-queue');
  await expect(queueCard).toContainText('Coda delle immagini');
  await expect(queueCard).toContainText(/\d+ in attesa · \d+ in corso · \d+ ferme/);
  await page.getByRole('button', { name: 'Manda un errore di prova' }).click();
  await expect(
    page.getByText("Sentry non è configurato: l'errore di prova è solo nel log del server."),
  ).toBeVisible();

  // ---------------------------------------------------------------------------------------------
  // Chi non è l'amministratore: 404, come una pagina che non esiste.
  // ---------------------------------------------------------------------------------------------
  const ownerContext = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: PHONE,
  });
  const owner = await ownerContext.newPage();
  const other = await signUpWithNewShop(owner, { name: 'Dueña Vigilada', shopName: otherShop });
  const denied = await owner.goto('/piattaforma');
  expect(denied?.status()).toBe(404);
  await expect(owner.getByRole('heading', { name: 'Página no encontrada' })).toBeVisible();
  await expect(owner.getByText('Panel de la plataforma')).toHaveCount(0);
  expect(await owner.title()).not.toContain('Panel de la plataforma');
  // Un evento di sicurezza per visita: la pagina e il suo titolo leggono l'accesso una volta sola.
  const deniedEvents = runSystemSql(
    `SELECT count(*) FROM "AuditLog" a JOIN "User" u ON u.id = a."actorUserId"
       WHERE a.action = 'security.platform_access_denied' AND lower(u.email) = lower('${other.email}')`,
  );
  expect(deniedEvents.trim().split('\n').at(-1)).toBe('1');

  // ---------------------------------------------------------------------------------------------
  // Interruttori: un codice sbagliato non cambia niente; pausa e ripresa con quello giusto.
  // ---------------------------------------------------------------------------------------------
  const images = page.getByTestId('switch-AI_IMAGES');
  await expect(images).toContainText('In funzione');
  await wrongCode(
    page,
    images.getByRole('button', { name: 'Metti in pausa' }),
    'Metti in pausa',
    secret,
  );
  await expect(images).toContainText('In funzione');

  await stepUp(
    page,
    images.getByRole('button', { name: 'Metti in pausa' }),
    'Metti in pausa',
    totpCode(secret),
  );
  await expect(page.getByText("Immagini con l'IA: in pausa")).toBeVisible();
  await expect(images).toContainText('In pausa');
  await stepUp(
    page,
    images.getByRole('button', { name: 'Riprendi' }),
    'Riprendi',
    totpCode(secret),
  );
  await expect(page.getByText("Immagini con l'IA: di nuovo in funzione")).toBeVisible();
  await expect(images).toContainText('In funzione');

  // ---------------------------------------------------------------------------------------------
  // La fioreria della seconda persona: piano e crediti.
  // ---------------------------------------------------------------------------------------------
  await tabs.getByRole('link', { name: 'Fiorerie' }).click();
  await page.getByRole('searchbox', { name: 'Cerca' }).fill(otherShop);
  await page.getByRole('button', { name: 'Filtra' }).click();
  await expect(page.getByText('1 fioreria')).toBeVisible();
  await expectNoSideScroll(page);
  await page.getByRole('link', { name: otherShop }).click();
  await expect(page.getByRole('heading', { level: 1, name: otherShop })).toBeVisible();
  await expect(page.getByTestId('platform-shop-team')).toContainText(other.email);
  // Il mese dei crediti della fioreria: dal primo all'ultimo giorno, nel suo fuso (la fine del
  // periodo è il primo del mese dopo, esclusa).
  const shopMonth = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: 'numeric',
  }).formatToParts(today);
  const year = Number(shopMonth.find((part) => part.type === 'year')?.value);
  const month = Number(shopMonth.find((part) => part.type === 'month')?.value);
  const medium = new Intl.DateTimeFormat('it-IT', { dateStyle: 'medium', timeZone: 'UTC' });
  await expect(
    page.getByText(
      `${medium.format(new Date(Date.UTC(year, month - 1, 1)))} – ${medium.format(new Date(Date.UTC(year, month, 0)))}`,
    ),
  ).toBeVisible();
  await expectNoSideScroll(page);

  const until = new Date(stamp + 60 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10);
  const plan = page.getByTestId('platform-shop-plan');
  // Fase di prova, senza piano: nessun limite di utenti (ADR-102).
  await expect(page.getByTestId('platform-shop-seats')).toHaveText(
    'Utenti: 1, senza limite (tutte le funzioni incluse).',
  );
  await stepUp(
    page,
    page.getByRole('button', { name: 'Cambia piano' }),
    'Cambia piano',
    totpCode(secret),
    async (dialog) => {
      await dialog.getByLabel('Piano').selectOption('PROFESSIONAL');
      await dialog.getByLabel('Stato').selectOption('ACTIVE');
      await dialog.getByLabel('Fino al').fill(until);
      await expect(dialog.getByLabel('Utenti extra')).toHaveValue('0');
      await dialog.getByLabel('Utenti extra').fill('2');
      await dialog.getByLabel('Nota').fill('Prova E2E del piano');
    },
  );
  await expect(page.getByText('Piano cambiato')).toBeVisible();
  await expect(plan).toContainText('Piano in uso: Profesional');
  await expect(plan).toContainText('Assegnato: Profesional · Attivo');
  // Un livello «Attivo» vale anche nella fase di prova: 3 utenti del livello più i 2 extra.
  await expect(page.getByTestId('platform-shop-seats')).toHaveText(
    'Utenti: 1 su 5 (3 del livello + 2 extra)',
  );

  await stepUp(
    page,
    page.getByRole('button', { name: 'Aggiungi crediti' }),
    'Aggiungi crediti',
    totpCode(secret),
    async (dialog) => {
      await dialog.getByLabel('Crediti per').selectOption('BOUQUET_PREVIEW');
      await dialog.getByLabel('Quanti').fill('15');
    },
  );
  await expect(page.getByText("Aggiunte 15 immagini con l'IA")).toBeVisible();
  const history = page.getByTestId('platform-shop-history');
  await expect(history).toContainText("Crediti delle immagini con l'IA aggiunti · +15 crediti");
  await expect(history).toContainText('Piano assegnato · Profesional · Attivo · + 2 utenti extra');

  // ---------------------------------------------------------------------------------------------
  // Sospensione della fioreria: la squadra non entra, i titolari ricevono l'email senza il motivo.
  // ---------------------------------------------------------------------------------------------
  await stepUp(
    page,
    page.getByRole('button', { name: 'Sospendi la fioreria' }),
    'Sospendi',
    totpCode(secret),
    async (dialog) => {
      await expect(dialog).toContainText('I titolari ricevono un’email, senza il motivo.');
      await dialog.getByLabel('Motivo').fill('Prova E2E: abuso simulato');
    },
  );
  await expect(page.getByText('Fioreria sospesa: i titolari ricevono l’email')).toBeVisible();
  await expect(page.getByTestId('platform-shop-status')).toContainText('Sospesa');

  const suspendedMail = await waitForEmail(other.email, { subject: 'está suspendida' });
  expect(suspendedMail.subject).toContain(otherShop);
  expect(suspendedMail.text).not.toContain('abuso simulato');

  await owner.goto(`/app/${other.slug}`);
  await expect(owner).toHaveURL(/\/app$/);
  const suspendedSection = owner.getByTestId('suspended-shops');
  await expect(suspendedSection).toContainText('Florerías suspendidas');
  await expect(suspendedSection).toContainText(otherShop);
  await expect(suspendedSection).toContainText(
    'Gardelia suspendió esta florería: el equipo no entra y los clientes no la ven.',
  );
  await expect(owner.getByRole('link', { name: 'Escribir a Gardelia' })).toHaveAttribute(
    'href',
    /^https:\/\/wa\.me\/524490000000\?text=/,
  );
  // Intanto la titolare non apre un'altra fioreria («Crear otra florería»).
  await owner.getByRole('link', { name: 'Crear otra florería' }).click();
  await owner.getByLabel('Nombre comercial').fill(`${otherShop} Bis`);
  await owner.getByLabel('Teléfono de contacto').fill('449 555 0123');
  await owner.getByRole('button', { name: 'Continuar' }).click();
  await owner.getByLabel('Calle y número').fill('Av. Universidad 940');
  await owner.getByLabel('Colonia').fill('Ciudad Universitaria');
  await owner.getByLabel('Código postal').fill('20131');
  await owner.getByLabel('Municipio o alcaldía').fill('Aguascalientes');
  await owner.getByRole('button', { name: 'Crear mi florería' }).click();
  await expect(
    owner.getByText('Una florería tuya está suspendida: mientras tanto no puedes abrir otra.'),
  ).toBeVisible();

  await stepUp(page, page.getByRole('button', { name: 'Riattiva' }), 'Riattiva', totpCode(secret));
  await expect(page.getByText('Fioreria di nuovo attiva')).toBeVisible();
  await expect(page.getByTestId('platform-shop-status')).toContainText('Attiva');
  await waitForEmail(other.email, { subject: 'está activa de nuevo' });
  await owner.goto('/app');
  await expect(owner).toHaveURL(new RegExp(`/app/${other.slug}$`));

  // ---------------------------------------------------------------------------------------------
  // La persona: «Cerca per email» (mai nell'indirizzo), sospesa e riattivata.
  // ---------------------------------------------------------------------------------------------
  await tabs.getByRole('link', { name: 'Persone' }).click();
  await page.getByLabel('Email').fill(other.email.toUpperCase());
  await page.getByRole('button', { name: 'Cerca' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Dueña Vigilada' })).toBeVisible();
  await expect(page).toHaveURL(/\/piattaforma\/persone\/[0-9a-f-]{36}$/);
  expect(page.url()).not.toContain('@');
  await expectNoSideScroll(page);

  await stepUp(
    page,
    page.getByRole('button', { name: 'Sospendi', exact: true }),
    'Sospendi',
    totpCode(secret),
    (dialog) => dialog.getByLabel('Motivo').fill('Prova E2E della persona'),
  );
  await expect(page.getByText(/^Persona sospesa/)).toBeVisible();
  await expect(page.getByTestId('platform-person-status')).toHaveText('Sospesa');

  // Sospesa non entra più: l'accesso dà il messaggio generico.
  const retryContext = await browser.newContext({
    storageState: { cookies: [], origins: [] },
    viewport: PHONE,
    extraHTTPHeaders: ownClientHeaders(),
  });
  const retry = await retryContext.newPage();
  await retry.goto('/login');
  await retry.getByLabel('Correo electrónico').fill(other.email);
  await retry.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
  await retry.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(retry.getByText('No pudimos iniciar tu sesión.', { exact: false })).toBeVisible();

  await stepUp(
    page,
    page.getByRole('button', { name: 'Riattiva', exact: true }),
    'Riattiva',
    totpCode(secret),
  );
  await expect(page.getByText('Persona di nuovo attiva')).toBeVisible();
  await expect(page.getByTestId('platform-person-status')).toHaveText('Attiva');
  await retry.getByLabel('Correo electrónico').fill(other.email);
  await retry.getByLabel('Contraseña', { exact: true }).fill(PASSWORD);
  await retry.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect(retry).toHaveURL(new RegExp(`/app/${other.slug}$`));
  await retryContext.close();
  await ownerContext.close();

  // «Aggiungi a una fioreria»: un indirizzo che non c'è è un errore del campo (il dialogo resta
  // aperto con quello che si è scritto); poi la fioreria dell'amministratore, come staff.
  const addToShop = await stepUp(
    page,
    page.getByRole('button', { name: 'Aggiungi a una fioreria' }),
    'Aggiungi',
    totpCode(secret),
    (dialog) => dialog.getByLabel('Indirizzo della fioreria').fill(`no-esiste-${stamp}`),
  );
  await expect(addToShop.getByText('Nessuna fioreria attiva con questo indirizzo.')).toBeVisible();
  await addToShop.getByLabel('Indirizzo della fioreria').fill(admin.slug);
  await addToShop.getByLabel("Codice dell'app di autenticazione").fill(totpCode(secret));
  await addToShop.getByRole('button', { name: 'Aggiungi', exact: true }).click();
  await expect(page.getByText(`Aggiunta a ${admin.slug} come Staff`)).toBeVisible();
  await expect(page.getByTestId('platform-person-shops')).toContainText(adminShop);

  // Le opinioni segnalate (vuote o quelle lasciate dalle altre prove): la pagina si apre.
  await tabs.getByRole('link', { name: 'Opinioni' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Opinioni segnalate' })).toBeVisible();
  await expectNoSideScroll(page);

  // ---------------------------------------------------------------------------------------------
  // Il registro: le operazioni, gli eventi di sicurezza e i filtri.
  // ---------------------------------------------------------------------------------------------
  await tabs.getByRole('link', { name: 'Registro' }).click();
  const log = page.getByTestId('platform-log');
  for (const text of [
    'Fioreria sospesa',
    'Fioreria riattivata',
    'Persona sospesa',
    'Persona riattivata',
    'Piano assegnato',
    "Interruttore cambiato · Immagini con l'IA: in pausa",
    'Tentativo di aprire il pannello senza permesso',
    'Codice sbagliato su una modifica del pannello',
  ]) {
    await expect(log.getByText(text).first()).toBeVisible();
  }
  await expect(log).toContainText('Nota: Prova E2E: abuso simulato');
  await expectNoSideScroll(page);
  await page.getByRole('link', { name: 'Modifiche' }).click();
  await expect(page).toHaveURL(/\/piattaforma\/registro\?tipo=changes$/);
  await expect(log.getByText('Fioreria sospesa').first()).toBeVisible();
  await expect(log.getByText('Scheda della fioreria aperta')).toHaveCount(0);
  await expect(log.getByText('Codice sbagliato su una modifica del pannello')).toHaveCount(0);
  await page.getByRole('link', { name: 'Sicurezza' }).click();
  await expect(
    log.getByText('Codice sbagliato su una modifica del pannello').first(),
  ).toBeVisible();
  await expect(log.getByText('Fioreria sospesa')).toHaveCount(0);

  // ---------------------------------------------------------------------------------------------
  // Per ultimo il blocco: il primo codice sbagliato conta già, altri 4 fermano le modifiche.
  // ---------------------------------------------------------------------------------------------
  await tabs.getByRole('link', { name: 'Panoramica' }).click();
  const pause = images.getByRole('button', { name: 'Metti in pausa' });
  for (let attempt = 0; attempt < 4; attempt += 1) {
    await wrongCode(page, pause, 'Metti in pausa', secret);
  }
  const locked = await stepUp(page, pause, 'Metti in pausa', totpCode(secret));
  await expect(
    locked.getByText(/^Modifiche bloccate fino alle .+: troppi codici sbagliati\.$/),
  ).toBeVisible();
  await locked.getByRole('button', { name: 'Annulla' }).click();
  await expect(images).toContainText('In funzione');
});
