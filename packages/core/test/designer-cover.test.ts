import { strFromU8, unzipSync } from 'fflate';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import { createTestUser } from '@floral/db/testing';
import {
  AUDIT_ACTIONS,
  DESIGN_VERSIONS_LIMIT,
  parseCsv,
  type BouquetPreviewSpec,
} from '@floral/domain';
import {
  MemoryStorage,
  NotFoundError,
  addBouquetPhoto,
  createCatalogItem,
  createCustomer,
  createDraftOrder,
  createQuoteFromConfiguration,
  deleteBouquetConfiguration,
  exportTenantData,
  getAiPreviewImage,
  getBouquetConfiguration,
  insertStyleReference,
  listBouquetConfigurations,
  listDesignVersions,
  requestBouquetPreview,
  saveBouquetConfiguration,
  setAiProvider,
  setDesignCover,
  setObjectStorage,
  updateCatalogItem,
  type AiImageProvider,
  type CatalogItemDto,
  type GeneratedImage,
  type TenantContext,
} from '../src/index';
import { processNextAiJob } from '../src/ai/worker';
import { assignTenantPlan } from '../src/platform';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * Diseñador (ADR-098): la copertina del disegno (automatica o scelta, mai un'immagine di una
 * composizione di prima), «Tutte le versioni», le righe dei preventivi e degli ordini che copiano
 * solo la copertina, le miniature, l'isolamento fra fiorerie e la forma dei contenitori.
 */

const db = getDb();
const storage = new MemoryStorage();
let operatorEmail: string;
let generatedPng: Uint8Array;

/** Un generatore vero ma finto: immagini PNG di 1024 px, una per richiesta. */
class StubProvider implements AiImageProvider {
  readonly id = 'stub';
  constructor(readonly model = 'stub-cover-v1') {}
  readonly simulated = false;
  readonly acceptsImages = false;
  readonly estimatedCostMicros = 40_000;

  async generate(_request: { readonly spec: BouquetPreviewSpec }): Promise<GeneratedImage> {
    return { bytes: generatedPng, contentType: 'image/png', costMicros: 35_000 };
  }
}

interface Kit {
  readonly shop: TestShop;
  readonly rose: CatalogItemDto;
  readonly kraft: CatalogItemDto;
}

async function createKit(name: string): Promise<Kit> {
  const shop = await createTestShop(name);
  await assignTenantPlan({
    operatorEmail,
    tenantSlug: shop.tenant.slug,
    planCode: 'PROFESSIONAL',
    status: 'PILOT',
  });
  return {
    shop,
    rose: await createCatalogItem(shop.owner, itemInput({ name: 'Rosa roja' })),
    kraft: await createCatalogItem(
      shop.owner,
      itemInput({
        name: 'Papel kraft',
        type: 'PACKAGING',
        saleUnit: 'PIECE',
        variety: null,
        colors: [],
      }),
    ),
  };
}

function save(kit: Kit, roses: number, id?: string, name = `Ramo ${roses} rosas`) {
  return saveBouquetConfiguration(
    kit.shop.owner,
    {
      name,
      style: 'ROMANTIC',
      size: 'MEDIUM',
      budget: '',
      notes: '',
      lines: [
        { catalogItemId: kit.rose.id, quantity: roses },
        { catalogItemId: kit.kraft.id, quantity: 1 },
      ],
    },
    id,
  );
}

/** Un'immagine pronta per il disegno (accoda e lavora il job). */
async function imageFor(kit: Kit, configurationId: string, anotherVersion = false) {
  const requested = await requestBouquetPreview(kit.shop.owner, configurationId, new Date(), {
    anotherVersion,
  });
  expect(await processNextAiJob({ onlyTenantId: kit.shop.tenant.tenantId })).toBe('succeeded');
  return requested.jobId;
}

async function photoBytes(color: string): Promise<Uint8Array> {
  return new Uint8Array(
    await sharp({ create: { width: 800, height: 900, channels: 3, background: color } })
      .jpeg()
      .toBuffer(),
  );
}

async function customerFor(kit: Kit) {
  return createCustomer(kit.shop.owner, {
    type: 'PERSON',
    displayName: 'Cliente Portada',
    legalName: null,
    taxId: null,
    email: null,
    phone: '+524495550124',
    notes: null,
    preferences: null,
    restrictions: null,
    tags: [],
    acquisitionChannel: null,
    marketingConsent: false,
  });
}

async function designRow(configurationId: string) {
  return withSystemContext(db, { reason: 'test: disegno' }, (tx) =>
    tx.bouquetConfiguration.findUniqueOrThrow({
      where: { id: configurationId },
      select: { coverKind: true, coverJobId: true, updatedAt: true },
    }),
  );
}

async function coverAudits(configurationId: string) {
  return withSystemContext(db, { reason: 'test: registro' }, (tx) =>
    tx.auditLog.findMany({
      where: { entityId: configurationId, action: AUDIT_ACTIONS.builderCoverSet },
      orderBy: { createdAt: 'asc' },
      select: { tenantId: true, actorUserId: true, metadata: true },
    }),
  );
}

async function securityEventsFor(entityId: string) {
  return withSystemContext(db, { reason: 'test: eventi di sicurezza' }, (tx) =>
    tx.auditLog.findMany({
      where: { tenantId: null, entityId, action: 'security.cross_tenant_access_attempt' },
    }),
  );
}

function coverOf(ctx: TenantContext, configurationId: string) {
  return getBouquetConfiguration(ctx, configurationId).then((design) => design.cover);
}

beforeAll(async () => {
  generatedPng = new Uint8Array(
    await sharp({ create: { width: 1024, height: 1024, channels: 3, background: '#c0392b' } })
      .png()
      .toBuffer(),
  );
  const operator = await createTestUser(db, { name: 'Operador Portada' });
  await withSystemContext(db, { reason: 'test: admin di piattaforma' }, (tx) =>
    tx.user.update({ where: { id: operator.id }, data: { platformRole: 'SUPER_ADMIN' } }),
  );
  operatorEmail = operator.email;
  setObjectStorage(storage);
  setAiProvider(new StubProvider());
});

afterAll(async () => {
  setAiProvider(undefined);
  setObjectStorage(null);
  await disconnectDb();
});

describe('la copertina di un disegno', () => {
  it('automatica: la foto vera, se no l’ultima immagine della composizione di oggi', async () => {
    const kit = await createKit('Florería Portada automática');
    const design = await save(kit, 12);
    expect(await coverOf(kit.shop.owner, design.id)).toBeNull();

    const first = await imageFor(kit, design.id);
    expect(await coverOf(kit.shop.owner, design.id)).toEqual({
      kind: 'AI',
      jobId: first,
      automatic: true,
    });
    const second = await imageFor(kit, design.id, true);
    expect(await coverOf(kit.shop.staff, design.id)).toEqual({
      kind: 'AI',
      jobId: second,
      automatic: true,
    });

    const { photo } = await addBouquetPhoto(
      kit.shop.owner,
      design.id,
      await photoBytes('#aa2233'),
      {},
    );
    expect(await coverOf(kit.shop.owner, design.id)).toEqual({
      kind: 'PHOTO',
      photoId: photo.id,
      automatic: true,
    });
    // L'elenco dice la stessa copertina (la miniatura della riga).
    const listed = await listBouquetConfigurations(kit.shop.owner);
    expect(listed.items.find((item) => item.id === design.id)?.cover).toEqual({
      kind: 'PHOTO',
      photoId: photo.id,
      automatic: true,
    });
  });

  it('«Usa come copertina» e «Torna automatica»: anche lo staff; il disegno non cambia', async () => {
    const kit = await createKit('Florería Portada elegida');
    const design = await save(kit, 12);
    const first = await imageFor(kit, design.id);
    const second = await imageFor(kit, design.id, true);
    const { photo } = await addBouquetPhoto(
      kit.shop.owner,
      design.id,
      await photoBytes('#2244aa'),
      {},
    );
    const before = await designRow(design.id);

    expect(await setDesignCover(kit.shop.staff, design.id, { kind: 'AI', jobId: first })).toEqual({
      kind: 'AI',
      jobId: first,
      automatic: false,
    });
    // Due clic uguali: una scrittura e una voce del registro sole.
    await setDesignCover(kit.shop.staff, design.id, { kind: 'AI', jobId: first });
    expect(await coverOf(kit.shop.owner, design.id)).toEqual({
      kind: 'AI',
      jobId: first,
      automatic: false,
    });
    const listed = await listBouquetConfigurations(kit.shop.owner);
    expect(listed.items.find((item) => item.id === design.id)?.cover).toMatchObject({
      kind: 'AI',
      jobId: first,
    });
    expect(await designRow(design.id)).toEqual({
      coverKind: 'AI',
      coverJobId: first,
      // «Modificato il» e l'ordine dell'elenco non cambiano per la copertina.
      updatedAt: before.updatedAt,
    });

    await setDesignCover(kit.shop.manager, design.id, { kind: 'PHOTO', jobId: '' });
    expect(await coverOf(kit.shop.owner, design.id)).toEqual({
      kind: 'PHOTO',
      photoId: photo.id,
      automatic: false,
    });
    await setDesignCover(kit.shop.owner, design.id, { kind: 'AUTO' });
    expect(await coverOf(kit.shop.owner, design.id)).toEqual({
      kind: 'PHOTO',
      photoId: photo.id,
      automatic: true,
    });
    expect(await designRow(design.id)).toMatchObject({ coverKind: null, coverJobId: null });

    const audits = await coverAudits(design.id);
    expect(audits.map((audit) => audit.metadata)).toEqual([
      { name: 'Ramo 12 rosas', kind: 'AI' },
      { name: 'Ramo 12 rosas', kind: 'PHOTO' },
      { name: 'Ramo 12 rosas', kind: 'AUTO' },
    ]);
    expect(audits[0]).toMatchObject({
      tenantId: kit.shop.tenant.tenantId,
      actorUserId: kit.shop.staff.userId,
    });
    expect(second).not.toBe(first);
  });

  it('la foto vera solo se c’è; un’immagine solo della composizione di oggi', async () => {
    const kit = await createKit('Florería Portada vigente');
    const design = await save(kit, 12);
    const twelve = await imageFor(kit, design.id);

    await expect(
      setDesignCover(kit.shop.owner, design.id, { kind: 'PHOTO' }),
    ).rejects.toMatchObject({ reason: 'builder_cover_no_photo' });
    await expect(setDesignCover(kit.shop.owner, design.id, { kind: 'AI' })).rejects.toMatchObject({
      fieldErrors: { jobId: 'required' },
    });
    await setDesignCover(kit.shop.owner, design.id, { kind: 'AI', jobId: twelve });

    // Cambiano i fiori: la scelta non vale più e la copertina torna automatica (nessuna immagine).
    await save(kit, 13, design.id);
    expect(await coverOf(kit.shop.owner, design.id)).toBeNull();
    await expect(
      setDesignCover(kit.shop.owner, design.id, { kind: 'AI', jobId: twelve }),
    ).rejects.toMatchObject({ reason: 'builder_cover_outdated' });
    const thirteen = await imageFor(kit, design.id);
    expect(await coverOf(kit.shop.owner, design.id)).toEqual({
      kind: 'AI',
      jobId: thirteen,
      automatic: true,
    });

    // Un'immagine non riuscita non si sceglie.
    const failed = await withSystemContext(db, { reason: 'test: immagine fallita' }, (tx) =>
      tx.aiJob.create({
        data: {
          tenantId: kit.shop.tenant.tenantId,
          feature: 'BOUQUET_PREVIEW',
          status: 'FAILED',
          requestedById: kit.shop.owner.userId,
          bouquetConfigurationId: design.id,
          inputHash: 'hash-fallita',
          input: {},
          estimatedCostMicros: 40_000,
        },
        select: { id: true },
      }),
    );
    await expect(
      setDesignCover(kit.shop.owner, design.id, { kind: 'AI', jobId: failed.id }),
    ).rejects.toMatchObject({ reason: 'builder_cover_outdated' });

    // Se i fiori tornano come prima, la scelta salvata torna a valere.
    await save(kit, 12, design.id);
    expect(await coverOf(kit.shop.owner, design.id)).toEqual({
      kind: 'AI',
      jobId: twelve,
      automatic: false,
    });
  });

  it('un disegno uguale sceglie l’immagine nata dall’altro (la cache è per contenuto)', async () => {
    const kit = await createKit('Florería Portada gemela');
    const original = await save(kit, 7, undefined, 'Ramo original');
    const shared = await imageFor(kit, original.id);
    const twin = await save(kit, 7, undefined, 'Ramo gemelo');

    expect(await coverOf(kit.shop.owner, twin.id)).toEqual({
      kind: 'AI',
      jobId: shared,
      automatic: true,
    });
    await setDesignCover(kit.shop.owner, twin.id, { kind: 'AI', jobId: shared });
    expect((await listDesignVersions(kit.shop.owner, twin.id)).versions).toEqual([
      expect.objectContaining({ jobId: shared, current: true, isCover: true }),
    ]);

    // Eliminato l'originale, l'immagine resta al gemello che la mostra (ADR-051) e resta copertina.
    await deleteBouquetConfiguration(kit.shop.owner, original.id);
    expect(await coverOf(kit.shop.owner, twin.id)).toEqual({
      kind: 'AI',
      jobId: shared,
      automatic: false,
    });
    expect((await getAiPreviewImage(kit.shop.owner, shared)).bytes.length).toBeGreaterThan(0);
    // E un disegno con la copertina scelta si elimina come gli altri.
    await deleteBouquetConfiguration(kit.shop.owner, twin.id);
    await expect(getBouquetConfiguration(kit.shop.owner, twin.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
  });
});

describe('la copertina resta se i fiori non cambiano (revisione del blocco)', () => {
  it('con una foto nuova in «Mis ramos», un altro modello e l’IA spenta', async () => {
    const kit = await createKit('Florería Portada estable');
    const design = await save(kit, 11);
    const first = await imageFor(kit, design.id);
    const second = await imageFor(kit, design.id, true);
    await setDesignCover(kit.shop.owner, design.id, { kind: 'AI', jobId: first });
    const chosen = { kind: 'AI', jobId: first, automatic: false };

    // Lo stile di «Mis ramos» entra nella chiave dell'IA, non nei fiori.
    const referenceId = randomUUID();
    await withTenantContext(db, kit.shop.owner, (tx) =>
      insertStyleReference(tx, kit.shop.owner, {
        id: referenceId,
        style: 'ROMANTIC',
        caption: null,
        storageKey: `tenants/${kit.shop.tenant.tenantId}/style-references/${referenceId}.jpg`,
        thumbKey: `tenants/${kit.shop.tenant.tenantId}/style-references/${referenceId}-thumb.jpg`,
        image: { bytes: new Uint8Array([1]), width: 10, height: 10, contentType: 'image/jpeg' },
      }),
    );
    expect(await coverOf(kit.shop.owner, design.id)).toEqual(chosen);
    const listed = await listBouquetConfigurations(kit.shop.owner);
    expect(listed.items.find((item) => item.id === design.id)?.cover).toEqual(chosen);

    // Un altro modello (o un prompt nuovo): le immagini restano dei fiori di oggi.
    setAiProvider(new StubProvider('stub-cover-v2'));
    expect(await coverOf(kit.shop.owner, design.id)).toEqual(chosen);
    expect(
      (await listDesignVersions(kit.shop.owner, design.id)).versions.map((version) => [
        version.jobId,
        version.current,
      ]),
    ).toEqual([
      [second, true],
      [first, true],
    ]);

    // Con l'IA spenta la copertina resta, anche nel preventivo nuovo.
    setAiProvider(null);
    try {
      expect(await coverOf(kit.shop.owner, design.id)).toEqual(chosen);
      const quote = await createQuoteFromConfiguration(kit.shop.owner, {
        configurationId: design.id,
        customerId: (await customerFor(kit)).id,
      });
      const line = await withSystemContext(db, { reason: 'test: riga' }, (tx) =>
        tx.quoteLine.findFirstOrThrow({
          where: { quoteId: quote.id },
          select: { previewJobId: true, bouquetPhotoId: true },
        }),
      );
      expect(line).toEqual({ previewJobId: first, bouquetPhotoId: null });
    } finally {
      setAiProvider(new StubProvider());
    }
  });
});

describe('«Tutte le versioni»', () => {
  it('quelle dei fiori di oggi ci sono sempre, anche dopo 30 immagini più nuove', async () => {
    const kit = await createKit('Florería Versiones de hoy');
    const design = await save(kit, 13);
    const today = await imageFor(kit, design.id);
    await withSystemContext(db, { reason: 'test: immagini più nuove di prima' }, async (tx) => {
      for (let index = 0; index < DESIGN_VERSIONS_LIMIT + 2; index++) {
        await tx.aiJob.create({
          data: {
            tenantId: kit.shop.tenant.tenantId,
            feature: 'BOUQUET_PREVIEW',
            status: 'SUCCEEDED',
            requestedById: kit.shop.owner.userId,
            bouquetConfigurationId: design.id,
            inputHash: `hash-nueva-${index}`,
            input: {},
            outputKey: `tenants/${kit.shop.tenant.tenantId}/ai-previews/nueva-${index}.png`,
            estimatedCostMicros: 40_000,
            createdAt: new Date(Date.now() + (index + 1) * 60_000),
          },
        });
      }
    });
    const listed = await listDesignVersions(kit.shop.owner, design.id);
    expect(listed.versions).toHaveLength(DESIGN_VERSIONS_LIMIT);
    expect(listed.more).toBe(true);
    expect(listed.versions.at(-1)).toMatchObject({ jobId: today, current: true, isCover: true });
    expect(listed.versions.filter((version) => version.current)).toHaveLength(1);
  });

  it('le immagini del disegno dalla più nuova, con quelle di una composizione di prima', async () => {
    const kit = await createKit('Florería Versiones');
    const design = await save(kit, 9);
    const before = await imageFor(kit, design.id);
    await save(kit, 10, design.id);
    const now = await imageFor(kit, design.id);
    const again = await imageFor(kit, design.id, true);

    const { versions, more, cover } = await listDesignVersions(kit.shop.staff, design.id);
    expect(versions.map((version) => [version.jobId, version.current, version.isCover])).toEqual([
      [again, true, true],
      [now, true, false],
      [before, false, false],
    ]);
    expect(versions[0]).toMatchObject({ mode: 'PROMPT', simulated: false });
    expect(more).toBe(false);
    expect(cover).toEqual({ kind: 'AI', jobId: again, automatic: true });
  });

  it('al massimo le ultime 30, e dice che ce ne sono altre', async () => {
    const kit = await createKit('Florería Muchas versiones');
    const design = await save(kit, 4);
    await withSystemContext(db, { reason: 'test: tante immagini' }, async (tx) => {
      for (let index = 0; index < DESIGN_VERSIONS_LIMIT + 2; index++) {
        await tx.aiJob.create({
          data: {
            tenantId: kit.shop.tenant.tenantId,
            feature: 'BOUQUET_PREVIEW',
            status: 'SUCCEEDED',
            requestedById: kit.shop.owner.userId,
            bouquetConfigurationId: design.id,
            inputHash: `hash-vieja-${index}`,
            input: {},
            outputKey: `tenants/${kit.shop.tenant.tenantId}/ai-previews/vieja-${index}.png`,
            estimatedCostMicros: 40_000,
            createdAt: new Date(Date.now() - (index + 1) * 60_000),
          },
        });
      }
    });
    const listed = await listDesignVersions(kit.shop.owner, design.id);
    expect(listed.versions).toHaveLength(DESIGN_VERSIONS_LIMIT);
    expect(listed.more).toBe(true);
    expect(listed.versions.every((version) => !version.current)).toBe(true);
  });
});

describe('preventivi e ordini dal disegno', () => {
  it('copiano solo la copertina; quelli già fatti non cambiano', async () => {
    const kit = await createKit('Florería Portada en cotización');
    const design = await save(kit, 6);
    const jobId = await imageFor(kit, design.id);
    const { photo } = await addBouquetPhoto(
      kit.shop.owner,
      design.id,
      await photoBytes('#cc3355'),
      {},
    );
    const customer = await customerFor(kit);
    const lineOf = (quoteId: string) =>
      withSystemContext(db, { reason: 'test: riga' }, (tx) =>
        tx.quoteLine.findFirstOrThrow({
          where: { quoteId },
          select: { previewJobId: true, bouquetPhotoId: true },
        }),
      );

    // Automatica: la foto vera.
    const withPhoto = await createQuoteFromConfiguration(kit.shop.owner, {
      configurationId: design.id,
      customerId: customer.id,
    });
    expect(await lineOf(withPhoto.id)).toEqual({ previewJobId: null, bouquetPhotoId: photo.id });

    // Scelta l'immagine dell'IA: il preventivo nuovo prende solo quella, il vecchio resta com'è.
    await setDesignCover(kit.shop.owner, design.id, { kind: 'AI', jobId });
    const withImage = await createQuoteFromConfiguration(kit.shop.owner, {
      configurationId: design.id,
      customerId: customer.id,
    });
    expect(await lineOf(withImage.id)).toEqual({ previewJobId: jobId, bouquetPhotoId: null });
    expect(await lineOf(withPhoto.id)).toEqual({ previewJobId: null, bouquetPhotoId: photo.id });

    const order = await createDraftOrder(kit.shop.owner, {
      configurationId: design.id,
      customerId: customer.id,
    });
    const orderLine = await withSystemContext(db, { reason: 'test: riga d’ordine' }, (tx) =>
      tx.orderLine.findFirstOrThrow({
        where: { orderId: order.id },
        select: { previewJobId: true, bouquetPhotoId: true },
      }),
    );
    expect(orderLine).toEqual({ previewJobId: jobId, bouquetPhotoId: null });
  });
});

describe('miniatura dell’immagine', () => {
  it('ridotta al volo per l’elenco; quella grande resta com’è', async () => {
    const kit = await createKit('Florería Miniatura');
    const design = await save(kit, 5);
    const jobId = await imageFor(kit, design.id);
    const full = await getAiPreviewImage(kit.shop.staff, jobId);
    expect(full.contentType).toBe('image/png');
    expect(await sharp(full.bytes).metadata()).toMatchObject({ width: 1024 });
    const thumb = await getAiPreviewImage(kit.shop.staff, jobId, 'thumb');
    expect(thumb.contentType).toBe('image/jpeg');
    const size = await sharp(thumb.bytes).metadata();
    expect(Math.max(size.width ?? 0, size.height ?? 0)).toBeLessThanOrEqual(480);
  });
});

describe('isolamento fra fiorerie', () => {
  it('disegno e immagine di un’altra fioreria: 404 con l’evento, niente cambiato', async () => {
    const shopA = await createKit('Florería Portada A');
    const shopB = await createKit('Florería Portada B');
    const designA = await save(shopA, 8);
    const jobA = await imageFor(shopA, designA.id);
    const designB = await save(shopB, 8);
    await imageFor(shopB, designB.id);

    await expect(
      setDesignCover(shopB.shop.owner, designA.id, { kind: 'AI', jobId: jobA }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(listDesignVersions(shopB.shop.owner, designA.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await securityEventsFor(designA.id)).length).toBeGreaterThanOrEqual(2);

    // L'immagine di A come copertina di un disegno di B: 404 con l'evento, anche se uguale.
    await expect(
      setDesignCover(shopB.shop.owner, designB.id, { kind: 'AI', jobId: jobA }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(getAiPreviewImage(shopB.shop.owner, jobA, 'thumb')).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect((await securityEventsFor(jobA)).length).toBeGreaterThanOrEqual(2);
    expect(await designRow(designB.id)).toMatchObject({ coverKind: null, coverJobId: null });
    expect(await designRow(designA.id)).toMatchObject({ coverKind: null, coverJobId: null });
    // Le versioni di B non vedono le immagini di A, anche con la stessa composizione.
    expect(
      (await listDesignVersions(shopB.shop.owner, designB.id)).versions.map((v) => v.jobId),
    ).not.toContain(jobA);
  });
});

describe('la forma dei contenitori nel catalogo', () => {
  it('si salva solo per i contenitori, resta se il modulo non la manda, va nell’esportazione', async () => {
    const kit = await createKit('Florería Floreros');
    const box = await createCatalogItem(
      kit.shop.owner,
      itemInput({
        name: 'Caja redonda',
        type: 'CONTAINER',
        saleUnit: 'PIECE',
        variety: null,
        colors: ['black'],
        heightCm: 18,
        widthCm: 20,
        containerShape: 'BOX',
      }),
    );
    expect(box.containerShape).toBe('BOX');
    // Un modulo senza il campo non la cambia; null la toglie (decide il nome).
    const kept = await updateCatalogItem(
      kit.shop.owner,
      box.id,
      itemInput({
        name: 'Caja redonda grande',
        type: 'CONTAINER',
        saleUnit: 'PIECE',
        variety: null,
        colors: ['black'],
      }),
    );
    expect(kept.containerShape).toBe('BOX');
    const cleared = await updateCatalogItem(
      kit.shop.owner,
      box.id,
      itemInput({
        name: 'Caja redonda grande',
        type: 'CONTAINER',
        saleUnit: 'PIECE',
        variety: null,
        colors: ['black'],
        containerShape: null,
      }),
    );
    expect(cleared.containerShape).toBeNull();
    await updateCatalogItem(
      kit.shop.owner,
      box.id,
      itemInput({
        name: 'Caja redonda grande',
        type: 'CONTAINER',
        saleUnit: 'PIECE',
        variety: null,
        colors: ['black'],
        heightCm: 18,
        widthCm: 20,
        containerShape: 'BASKET',
      }),
    );
    const updated = await withSystemContext(db, { reason: 'test: registro del catalogo' }, (tx) =>
      tx.auditLog.findFirstOrThrow({
        where: { entityId: box.id, action: AUDIT_ACTIONS.catalogItemUpdated },
        orderBy: { createdAt: 'desc' },
        select: { metadata: true },
      }),
    );
    expect(JSON.stringify(updated.metadata)).toContain('containerShape');

    // Un altro tipo non ha la forma, anche se il modulo la manda.
    const paper = await createCatalogItem(
      kit.shop.owner,
      itemInput({
        name: 'Papel en caja',
        type: 'PACKAGING',
        saleUnit: 'PIECE',
        variety: null,
        colors: [],
        containerShape: 'BOX',
      }),
    );
    expect(paper.containerShape).toBeNull();

    const entries = unzipSync((await exportTenantData(kit.shop.owner)).bytes);
    const [header, ...rows] = parseCsv(
      strFromU8(entries['catalogo.csv']!).replace(/^\uFEFF/, ''),
      ',',
    );
    const table = rows.map((row) =>
      Object.fromEntries(header!.map((key, index) => [key, row[index] ?? ''])),
    );
    expect(table.find((row) => row.id === box.id)).toMatchObject({
      'Forma del contenedor': 'Canasta',
      'Alto (cm)': '18',
      'Ancho (cm)': '20',
    });
    expect(table.find((row) => row.id === paper.id)).toMatchObject({
      'Forma del contenedor': '',
    });
  });
});
