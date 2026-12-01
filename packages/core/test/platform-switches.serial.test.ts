import sharp from 'sharp';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext } from '@floral/db';
import { createTestUser, type TestUser } from '@floral/db/testing';
import {
  AUDIT_ACTIONS,
  addDays,
  dayOfWeek,
  toIsoDate,
  todayInTimeZone,
  type AssistantAnswerOutput,
  type AssistantModel,
  type AssistantRecognitionOutput,
  type BouquetPreviewSpec,
} from '@floral/domain';
import {
  getPlatformOverview,
  getPlatformSwitchesForPanel,
  setPlatformSwitch,
  type PlatformContext,
} from '../src/admin';
import {
  MemoryMailer,
  MemoryStorage,
  acceptCarePortalInvite,
  addCarePlant,
  addCustomerAddress,
  answerMyAssistantCase,
  confirmCareContract,
  createCareContract,
  createCareSlot,
  createCatalogItem,
  createCustomer,
  getAiQuota,
  getBouquetPreview,
  getCareSettings,
  getMyAssistant,
  getPlatformPauses,
  giveAssistantCredits,
  inviteCarePortal,
  requestBouquetPreview,
  saveBouquetConfiguration,
  setAiProvider,
  setObjectStorage,
  setPlantAssistant,
  startMyAssistantCase,
  updateCareSettings,
  updatePrimaryLocation,
  type AiImageProvider,
  type AssistantCallResult,
  type BuyerContext,
  type CarePortalDeps,
  type GeneratedImage,
  type PlantAssistant,
  type TenantContext,
} from '../src/index';
import { processNextAiJob } from '../src/ai/worker';
import { assignTenantPlan, changePlatformSwitch, grantAiCredits } from '../src/platform';
import { createTestShop, itemInput, type TestShop } from '../src/testing';
import { auditRows, createPanelAdmin, panelContext } from './support/platform';

/**
 * Gli interruttori del pannello della piattaforma (ADR-099). Cambiano lo stato di TUTTA la
 * piattaforma: questo file gira da solo, dopo gli altri progetti (`core-serial`), e rimette sempre
 * tutto in funzione (cancella la riga degli interruttori dopo ogni test).
 *
 *  - Immagini in pausa: niente richieste nuove (`ai_paused`, anche «Genera un'altra versione»), ma le
 *    immagini già fatte o in corso si mostrano senza crediti; i lavori in coda aspettano la ripresa.
 *  - Assistente in pausa: niente consulte nuove (`assistant_paused`), crediti invariati.
 */

const db = getDb();
const TZ = 'America/Mexico_City';
const STAMP = Date.now().toString(36);

async function resetSwitches(): Promise<void> {
  await withSystemContext(db, { reason: 'test: interruttori di nuovo in funzione' }, (tx) =>
    tx.platformSettings.deleteMany({}),
  );
}

let admin: TestUser;
let ctx: PlatformContext;

beforeAll(async () => {
  await resetSwitches();
  admin = await createPanelAdmin('Admin Interruptores');
  ctx = await panelContext(admin);
  setObjectStorage(new MemoryStorage());
});

afterEach(async () => {
  await resetSwitches();
});

afterAll(async () => {
  await resetSwitches();
  setAiProvider(undefined);
  setPlantAssistant(undefined);
  setObjectStorage(null);
  await disconnectDb();
});

describe('gli interruttori', () => {
  it('nessuna riga = tutto in funzione; il cambio va nel registro, una volta sola', async () => {
    expect(await getPlatformSwitchesForPanel(ctx)).toEqual({
      aiImagesPaused: false,
      plantAssistantPaused: false,
      updatedAt: null,
    });
    await expect(
      setPlatformSwitch(ctx, { switchName: 'NOPE', paused: 'on' }),
    ).rejects.toMatchObject({ fieldErrors: { switchName: 'invalid_option' } });
    expect(await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: 'on' })).toEqual({
      switchName: 'AI_IMAGES',
      paused: true,
      changed: true,
    });
    expect(await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: 'true' })).toMatchObject(
      {
        changed: false,
      },
    );
    expect(await getPlatformSwitchesForPanel(ctx)).toMatchObject({
      aiImagesPaused: true,
      plantAssistantPaused: false,
      updatedAt: expect.any(Date),
    });
    expect((await getPlatformOverview(ctx)).switches.aiImagesPaused).toBe(true);
    // Dalla riserva su GitHub, con l'email dell'operatore.
    expect(
      await changePlatformSwitch({
        operatorEmail: admin.email,
        switchName: 'AI_IMAGES',
        paused: false,
      }),
    ).toMatchObject({ paused: false, changed: true });
    await expect(
      changePlatformSwitch({
        operatorEmail: (await createTestUser(db)).email,
        switchName: 'PLANT_ASSISTANT',
        paused: true,
      }),
    ).rejects.toMatchObject({ reason: 'platform_admin_required' });

    const rows = await auditRows({
      tenantId: null,
      actorUserId: admin.id,
      action: AUDIT_ACTIONS.platformSwitchChanged,
    });
    expect(rows.map((row) => row.metadata)).toEqual([
      { switch: 'AI_IMAGES', paused: true, via: 'platform-panel' },
      { switch: 'AI_IMAGES', paused: false, via: 'platform-cli' },
    ]);
    expect(rows[0]).toMatchObject({ entityType: 'PlatformSettings', entityId: null });
  });

  it('la fioreria vede le pause, staff compreso; il permesso si controlla per primo', async () => {
    const shop = await createTestShop('Florería Ve Pausas');
    expect(await getPlatformPauses(shop.staff)).toEqual({
      aiImagesPaused: false,
      plantAssistantPaused: false,
    });
    await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: 'true' });
    expect(await getPlatformPauses(shop.owner)).toEqual({
      aiImagesPaused: true,
      plantAssistantPaused: false,
    });
    await setPlatformSwitch(ctx, { switchName: 'PLANT_ASSISTANT', paused: 'true' });
    await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: 'false' });
    expect(await getPlatformPauses(shop.staff)).toEqual({
      aiImagesPaused: false,
      plantAssistantPaused: true,
    });
    // Un ruolo senza `tenant:read` non arriva alla lettura.
    await expect(
      getPlatformPauses({ ...shop.staff, role: 'NONE' } as unknown as TenantContext),
    ).rejects.toMatchObject({ reason: 'tenant:read' });
  });
});

// -----------------------------------------------------------------------------
// Immagini con l'IA
// -----------------------------------------------------------------------------

class StubProvider implements AiImageProvider {
  readonly id = 'stub';
  readonly model = `stub-switches-${STAMP}`;
  readonly simulated = false;
  readonly acceptsImages = false;
  readonly estimatedCostMicros = 40_000;
  calls = 0;

  async generate(_request: { readonly spec: BouquetPreviewSpec }): Promise<GeneratedImage> {
    this.calls += 1;
    return { bytes: new Uint8Array([137, 80, 78, 71, 1]), contentType: 'image/png', costMicros: 1 };
  }
}

describe('la pausa delle immagini con l’IA', () => {
  it('niente di nuovo, nemmeno un’altra versione; il già fatto si mostra; la coda aspetta', async () => {
    const provider = new StubProvider();
    setAiProvider(provider);
    const shop = await createTestShop('Florería Pausa IA');
    await assignTenantPlan({
      operatorEmail: admin.email,
      tenantSlug: shop.tenant.slug,
      planCode: 'PROFESSIONAL',
      status: 'PILOT',
    });
    const rose = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa roja' }));
    const design = (roses: number) =>
      saveBouquetConfiguration(shop.owner, {
        name: `Ramo ${roses}`,
        style: 'ROMANTIC',
        size: 'MEDIUM',
        budget: '',
        notes: '',
        lines: [{ catalogItemId: rose.id, quantity: roses }],
      });
    const done = await design(5);
    const waiting = await design(7);
    const fresh = await design(9);
    const ready = await requestBouquetPreview(shop.owner, done.id);
    expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId })).toBe('succeeded');
    const queued = await requestBouquetPreview(shop.owner, waiting.id);
    expect(queued.status).toBe('QUEUED');
    const used = (await getAiQuota(shop.owner)).includedUsed;

    await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: 'on' });
    // Il già fatto e il in corso si mostrano, senza crediti.
    expect(await getBouquetPreview(shop.owner, done.id)).toMatchObject({
      paused: true,
      preview: { jobId: ready.jobId, status: 'SUCCEEDED' },
    });
    expect(await requestBouquetPreview(shop.owner, done.id)).toMatchObject({
      jobId: ready.jobId,
      reused: true,
    });
    expect(await requestBouquetPreview(shop.owner, waiting.id)).toMatchObject({
      jobId: queued.jobId,
      reused: true,
    });
    // Niente di nuovo.
    await expect(requestBouquetPreview(shop.owner, fresh.id)).rejects.toMatchObject({
      reason: 'ai_paused',
    });
    await expect(
      requestBouquetPreview(shop.owner, done.id, new Date(), { anotherVersion: true }),
    ).rejects.toMatchObject({ reason: 'ai_paused' });
    expect((await getAiQuota(shop.owner)).includedUsed).toBe(used);
    // La coda aspetta: il lavoro non parte.
    expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId })).toBe('idle');
    expect((await getBouquetPreview(shop.owner, waiting.id)).preview?.status).toBe('QUEUED');
    expect(provider.calls).toBe(1);

    await setPlatformSwitch(ctx, { switchName: 'AI_IMAGES', paused: '' });
    expect((await getBouquetPreview(shop.owner, done.id)).paused).toBe(false);
    expect(await processNextAiJob({ onlyTenantId: shop.tenant.tenantId })).toBe('succeeded');
    expect((await getBouquetPreview(shop.owner, waiting.id)).preview?.status).toBe('SUCCEEDED');
    expect((await requestBouquetPreview(shop.owner, fresh.id)).status).toBe('QUEUED');
    setAiProvider(undefined);
  });
});

// -----------------------------------------------------------------------------
// Asistente de plantas
// -----------------------------------------------------------------------------

const USAGE = { inputTokens: 1_000, outputTokens: 100, cacheCreationTokens: 0, cacheReadTokens: 0 };

class FakeAssistant implements PlantAssistant {
  readonly id = 'anthropic' as const;
  readonly simulated = false;
  calls = 0;

  constructor(readonly model: AssistantModel) {}

  #result<T>(value: T): AssistantCallResult<T> {
    return {
      outcome: 'ok',
      value,
      usage: USAGE,
      costMicros: 150,
      servedModel: this.model,
      stopReason: 'end_turn',
      errorCode: null,
      durationMs: 5,
    };
  }

  async recognize() {
    this.calls += 1;
    const recognition: AssistantRecognitionOutput = {
      photoUsable: true,
      candidates: [{ slug: 'telefono', likelihood: 'high' }],
      notInList: false,
      condition: 'Hojas sanas.',
      looksUnhealthy: false,
    };
    return this.#result(recognition);
  }

  async answer() {
    this.calls += 1;
    const answer: AssistantAnswerOutput = {
      answer: 'Riega menos.',
      steps: ['Toca la tierra antes de regar.'],
      unsure: false,
      askFlorist: false,
    };
    return this.#result(answer);
  }
}

async function careContractWithPerson(
  shop: TestShop,
): Promise<{ readonly subscriptionId: string; readonly person: BuyerContext }> {
  const ctx: TenantContext = shop.owner;
  await updatePrimaryLocation(ctx, {
    addressLine1: 'Av. Madero 1',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryRadiusKm: '15',
    placeId: `ChIJ_switches_${ctx.tenantSlug}`,
    latitude: '21.8818',
    longitude: '-102.2916',
  });
  await updateCareSettings(ctx, {
    visitFee: '450',
    careFeeSmall: '10',
    careFeeMedium: '20',
    careFeeLarge: '40',
    frequencies: ['WEEKLY'],
    maxDistanceKm: '',
    minNoticeHours: '24',
    missedVisitPolicy: 'COUNTS',
    deadPlantPolicy: 'QUOTE',
    paymentDueDays: '10',
    termsText: '',
  });
  const start = addDays(todayInTimeZone(TZ), 2);
  const slot = await createCareSlot(ctx, {
    weekday: String(dayOfWeek(start)),
    start: '09:00',
    end: '10:00',
    capacity: '3',
  });
  const customer = await createCustomer(ctx, {
    type: 'COMPANY',
    displayName: `Oficinas Pausa ${STAMP}`,
    legalName: null,
    taxId: null,
    email: null,
    phone: '+524495550188',
    notes: null,
    preferences: null,
    restrictions: null,
    tags: [],
    acquisitionChannel: null,
    marketingConsent: false,
  });
  const place = await addCustomerAddress(ctx, customer.id, {
    label: 'Oficina',
    recipientName: '',
    recipientPhone: '',
    addressLine1: 'Av. Universidad 300',
    addressLine2: '',
    neighborhood: 'Centro',
    city: 'Aguascalientes',
    region: 'AGU',
    postalCode: '20000',
    deliveryNotes: '',
    placeId: `ChIJ_switches_office_${STAMP}`,
    latitude: '21.9',
    longitude: '-102.2916',
  });
  const settings = await getCareSettings(ctx);
  const contract = await createCareContract(ctx, customer.id, {
    customerAddressId: place.id,
    frequency: 'WEEKLY',
    slotIds: [slot.id],
    startDate: toIsoDate(start),
    seats: '',
    serviceIds: settings.services
      .filter((service) => service.presetKey === 'watering')
      .map((service) => service.id),
    contactName: 'Recepción',
    contactPhone: '',
    accessNotes: '',
    notes: '',
    outOfRangeConfirmed: '',
  });
  await addCarePlant(ctx, contract.id, {
    name: 'Potos de recepción',
    quantity: '1',
    size: 'MEDIUM',
    location: 'Junto a la ventana',
  });
  await confirmCareContract(ctx, contract.id);

  const deps: CarePortalDeps = {
    mailer: new MemoryMailer(),
    appUrl: 'https://gardelia.example.test',
    secret: 'a'.repeat(48),
  };
  const user = await createTestUser(db);
  const invite = await inviteCarePortal(
    ctx,
    contract.id,
    { email: user.email, scope: 'CONTRACT', canSeeMoney: 'on' },
    deps,
  );
  const person: BuyerContext = { userId: user.id, country: 'MX' };
  await acceptCarePortalInvite({
    secret: deps.secret,
    token: invite.url.split('/').pop() ?? '',
    buyer: person,
    userEmail: user.email,
  });
  return { subscriptionId: contract.id, person };
}

async function jpeg(): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width: 800, height: 600, channels: 3, background: '#3f6b4f' } })
      .jpeg()
      .toBuffer(),
  );
}

describe('la pausa dell’Asistente de plantas', () => {
  it('niente consulte nuove né risposte, crediti invariati; alla ripresa tutto come prima', async () => {
    const main = new FakeAssistant('claude-opus-5-5');
    const care = new FakeAssistant('claude-haiku-5-5');
    setPlantAssistant({ main, care });
    const shop = await createTestShop('Florería Pausa Asistente');
    const { subscriptionId, person } = await careContractWithPerson(shop);
    await grantAiCredits({
      operatorEmail: admin.email,
      tenantSlug: shop.tenant.slug,
      units: 5,
      feature: 'PLANT_ASSISTANT',
    });
    await giveAssistantCredits(shop.owner, subscriptionId, { credits: '3' });
    const opened = await startMyAssistantCase(
      person,
      subscriptionId,
      { locale: 'es-MX' },
      await jpeg(),
    );
    const question = { kind: 'CARE', question: '¿Cada cuánto la riego?', speciesSlug: 'telefono' };
    const before = await getMyAssistant(person, subscriptionId, 'es-MX');
    expect(before).toMatchObject({ paused: false, credits: { remaining: 3 } });
    const callsBefore = main.calls + care.calls;

    await setPlatformSwitch(ctx, { switchName: 'PLANT_ASSISTANT', paused: 'on' });
    expect(await getMyAssistant(person, subscriptionId, 'es-MX')).toMatchObject({
      paused: true,
      credits: { allocated: 3, used: 0, remaining: 3 },
    });
    await expect(
      startMyAssistantCase(person, subscriptionId, { locale: 'es-MX' }, await jpeg()),
    ).rejects.toMatchObject({ reason: 'assistant_paused' });
    await expect(
      answerMyAssistantCase(person, subscriptionId, opened.id, 'es-MX', question),
    ).rejects.toMatchObject({ reason: 'assistant_paused' });
    // Nessuna chiamata al modello, nessuna riserva, nessun credito usato.
    expect(main.calls + care.calls).toBe(callsBefore);
    const holds = await withSystemContext(db, { reason: 'test: riserve' }, (tx) =>
      tx.assistantCreditHold.count({ where: { subscriptionId } }),
    );
    expect(holds).toBe(0);
    expect((await getMyAssistant(person, subscriptionId, 'es-MX')).credits.remaining).toBe(3);

    await setPlatformSwitch(ctx, { switchName: 'PLANT_ASSISTANT', paused: '' });
    await answerMyAssistantCase(person, subscriptionId, opened.id, 'es-MX', question);
    expect(await getMyAssistant(person, subscriptionId, 'es-MX')).toMatchObject({
      paused: false,
      credits: { used: 1, remaining: 2 },
    });
    setPlantAssistant(undefined);
  });
});
