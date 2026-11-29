import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  addCatalogExtra,
  addCatalogSize,
  createCatalogItem,
  getCatalogExtras,
  getOnlineStoreSettings,
  moveCatalogItemExtra,
  removeCatalogExtra,
  setCatalogItemArchived,
  setCatalogItemAvailability,
  updateStoreArrange,
  type CatalogItemDto,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/**
 * I complementi di un prodotto e la confezione nelle Impostazioni del negozio (marketplace M2-2,
 * ADR-091): chi può averli, cosa può esserlo, i 6, l'ordine, chi li cambia; isolamento fra
 * fiorerie con l'evento di sicurezza.
 */

const db = getDb();

let shop: TestShop;
let other: TestShop;
let ramo: CatalogItemDto;
let planta: CatalogItemDto;
let rosa: CatalogItemDto;
let florero: CatalogItemDto;
let globo: CatalogItemDto;
let follaje: CatalogItemDto;
let papel: CatalogItemDto;
let ramoB: CatalogItemDto;
let floreroB: CatalogItemDto;
let papelB: CatalogItemDto;

const piece = (type: string, name: string, overrides: Record<string, unknown> = {}) =>
  itemInput({ type, name, saleUnit: 'PIECE', variety: null, colors: [], ...overrides });

const accessory = (target: TestShop, name: string) =>
  createCatalogItem(target.owner, piece('ACCESSORY', name, { priceMinor: 12_000 }));

beforeAll(async () => {
  shop = await createTestShop('Florería Complementos');
  other = await createTestShop('Florería Complementos Ajena');
  ramo = await createCatalogItem(
    shop.owner,
    piece('BOUQUET', 'Ramo Clásico', { colors: ['pink'] }),
  );
  planta = await createCatalogItem(shop.owner, piece('PLANT', 'Monstera'));
  rosa = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa roja' }));
  florero = await createCatalogItem(shop.owner, piece('CONTAINER', 'Florero de vidrio'));
  globo = await accessory(shop, 'Globo');
  follaje = await createCatalogItem(
    shop.owner,
    itemInput({ type: 'FOLIAGE', name: 'Eucalipto', saleUnit: 'BUNCH', variety: null }),
  );
  papel = await createCatalogItem(
    shop.owner,
    piece('PACKAGING', 'Papel coreano', { colors: ['pink', 'white'] }),
  );
  ramoB = await createCatalogItem(other.owner, piece('BOUQUET', 'Ramo ajeno'));
  floreroB = await createCatalogItem(other.owner, piece('CONTAINER', 'Florero ajeno'));
  papelB = await createCatalogItem(other.owner, piece('PACKAGING', 'Papel ajeno'));
});

afterAll(async () => {
  await disconnectDb();
});

async function auditOf(target: TestShop, entityId: string) {
  return withTenantContext(db, target.owner, (tx) =>
    tx.auditLog.findMany({
      where: { tenantId: target.owner.tenantId, entityId },
      orderBy: { createdAt: 'asc' },
    }),
  );
}

async function securityEventsFor(entityId: string) {
  return withSystemContext(db, { reason: 'test: eventi di sicurezza dei complementi' }, (tx) =>
    tx.auditLog.findMany({
      where: { tenantId: null, entityId, action: 'security.cross_tenant_access_attempt' },
    }),
  );
}

/** L'ordine salvato nel database: 0, 1, 2… senza buchi. */
async function storedOrder(itemId: string) {
  const rows = await withTenantContext(db, shop.owner, (tx) =>
    tx.catalogItemExtra.findMany({
      where: { tenantId: shop.owner.tenantId, itemId },
      orderBy: { sortOrder: 'asc' },
      select: { extraItemId: true, sortOrder: true },
    }),
  );
  return rows.map((row) => [row.extraItemId, row.sortOrder]);
}

describe('«Agregar complemento»', () => {
  it('ramos, piante e fiori hanno complementi, in fondo all’elenco; il registro tiene i nomi del catalogo', async () => {
    await addCatalogExtra(shop.manager, ramo.id, { extraItemId: florero.id });
    await addCatalogExtra(shop.owner, ramo.id, { extraItemId: globo.id });
    const tab = await getCatalogExtras(shop.owner, ramo.id);
    expect(tab).toMatchObject({
      role: 'owner',
      owner: { id: ramo.id, name: 'Ramo Clásico' },
      limit: 6,
      canAdd: true,
      canWrite: true,
    });
    expect(tab.extras.map((extra) => [extra.name, extra.type])).toEqual([
      ['Florero de vidrio', 'CONTAINER'],
      ['Globo', 'ACCESSORY'],
    ]);
    // Fra i candidati solo accessori e floreros attivi, non già scelti, mai il prodotto stesso.
    const candidates = tab.candidates.map((item) => item.id);
    expect(candidates).not.toContain(florero.id);
    expect(candidates).not.toContain(globo.id);
    expect(candidates).not.toContain(ramo.id);
    expect(candidates).not.toContain(follaje.id);
    expect(candidates).not.toContain(papel.id);
    expect(candidates).not.toContain(floreroB.id);
    expect(tab.candidates.every((item) => ['ACCESSORY', 'CONTAINER'].includes(item.type))).toBe(
      true,
    );
    expect(await storedOrder(ramo.id)).toEqual([
      [florero.id, 0],
      [globo.id, 1],
    ]);

    // Anche una pianta e dei fiori a stelo.
    await addCatalogExtra(shop.owner, planta.id, { extraItemId: florero.id });
    await addCatalogExtra(shop.owner, rosa.id, { extraItemId: florero.id });
    expect((await getCatalogExtras(shop.owner, rosa.id)).extras.map((extra) => extra.id)).toEqual([
      florero.id,
    ]);

    const audit = await auditOf(shop, ramo.id);
    expect(audit.map((row) => row.action)).toContain('catalog_item.extra_added');
    expect(audit.find((row) => row.action === 'catalog_item.extra_added')?.metadata).toMatchObject({
      name: 'Ramo Clásico',
      extraName: 'Florero de vidrio',
      extraItemId: florero.id,
    });
  });

  it('mai sé stesso, mai fogliame, carta o un archiviato; un doppione e il settimo si fermano', async () => {
    const reasonOf = (promise: Promise<unknown>) =>
      promise.then(
        () => null,
        (error: unknown) => (error instanceof ConflictError ? error.reason : error),
      );
    const owner = await createCatalogItem(shop.owner, piece('BOUQUET', 'Ramo Completo'));
    expect(await reasonOf(addCatalogExtra(shop.owner, owner.id, { extraItemId: owner.id }))).toBe(
      'catalog_extra_self',
    );
    for (const wrong of [follaje.id, papel.id, ramo.id, planta.id]) {
      expect(await reasonOf(addCatalogExtra(shop.owner, owner.id, { extraItemId: wrong }))).toBe(
        'catalog_extra_not_extra',
      );
    }
    const archived = await accessory(shop, 'Peluche archivado');
    await setCatalogItemArchived(shop.owner, archived.id, true);
    expect(
      await reasonOf(addCatalogExtra(shop.owner, owner.id, { extraItemId: archived.id })),
    ).toBe('catalog_extra_not_extra');
    // Un florero o un accessorio non hanno complementi loro.
    expect(await reasonOf(addCatalogExtra(shop.owner, florero.id, { extraItemId: globo.id }))).toBe(
      'catalog_extra_not_allowed',
    );
    expect((await getCatalogExtras(shop.owner, florero.id)).role).toBe('none');

    const six: string[] = [];
    for (let index = 1; index <= 6; index += 1) {
      const item = await accessory(shop, `Complemento ${index}`);
      await addCatalogExtra(shop.owner, owner.id, { extraItemId: item.id });
      six.push(item.id);
    }
    expect(await reasonOf(addCatalogExtra(shop.owner, owner.id, { extraItemId: six[0]! }))).toBe(
      'catalog_extra_already',
    );
    const seventh = await accessory(shop, 'Complemento 7');
    expect(await reasonOf(addCatalogExtra(shop.owner, owner.id, { extraItemId: seventh.id }))).toBe(
      'catalog_extra_full',
    );
    const full = await getCatalogExtras(shop.owner, owner.id);
    expect(full).toMatchObject({ canAdd: false, candidates: [] });
    expect(full.extras).toHaveLength(6);

    // Un ID che non è un UUID è un errore del modulo.
    await expect(
      addCatalogExtra(shop.owner, owner.id, { extraItemId: 'non-un-id' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('due «Agregar» insieme sull’ultimo posto: uno solo passa', async () => {
    const owner = await createCatalogItem(shop.owner, piece('BOUQUET', 'Ramo Concurrido'));
    for (let index = 1; index <= 5; index += 1) {
      const item = await accessory(shop, `Concurrido ${index}`);
      await addCatalogExtra(shop.owner, owner.id, { extraItemId: item.id });
    }
    const [first, second] = await Promise.all([
      accessory(shop, 'Concurrido A'),
      accessory(shop, 'Concurrido B'),
    ]);
    const results = await Promise.allSettled([
      addCatalogExtra(shop.owner, owner.id, { extraItemId: first.id }),
      addCatalogExtra(shop.manager, owner.id, { extraItemId: second.id }),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    const rejected = results.find((result) => result.status === 'rejected');
    expect((rejected as PromiseRejectedResult).reason).toMatchObject({
      reason: 'catalog_extra_full',
    });
    expect((await storedOrder(owner.id)).map(([, order]) => order)).toEqual([0, 1, 2, 3, 4, 5]);

    // Lo stesso complemento due volte insieme: uno solo.
    const twice = await createCatalogItem(shop.owner, piece('BOUQUET', 'Ramo Doble'));
    const doubled = await Promise.allSettled([
      addCatalogExtra(shop.owner, twice.id, { extraItemId: globo.id }),
      addCatalogExtra(shop.owner, twice.id, { extraItemId: globo.id }),
    ]);
    expect(doubled.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect((await getCatalogExtras(shop.owner, twice.id)).extras).toHaveLength(1);
  });

  it('un gruppo di tamaños usa i complementi del principale; un tamaño non è un complemento', async () => {
    const { sizeId } = await addCatalogSize(shop.owner, ramo.id, {
      mode: 'copy',
      label: 'Mediano',
      mainLabel: 'Chico',
      priceMinor: 89_000,
    });
    const sizeTab = await getCatalogExtras(shop.owner, sizeId);
    expect(sizeTab).toMatchObject({
      role: 'size',
      owner: { id: ramo.id },
      extras: [],
      canAdd: false,
    });
    await expect(
      addCatalogExtra(shop.owner, sizeId, { extraItemId: globo.id }),
    ).rejects.toMatchObject({ reason: 'catalog_extra_on_size' });

    // Il tamaño di un globo non si propone da solo: lo è il principale del suo gruppo.
    const big = await addCatalogSize(shop.owner, globo.id, {
      mode: 'copy',
      label: 'Grande',
      mainLabel: 'Chico',
      priceMinor: 20_000,
    });
    await expect(
      addCatalogExtra(shop.owner, planta.id, { extraItemId: big.sizeId }),
    ).rejects.toMatchObject({ reason: 'catalog_extra_not_extra' });
    expect(
      (await getCatalogExtras(shop.owner, planta.id)).candidates.map((item) => item.id),
    ).not.toContain(big.sizeId);
  });
});

describe('un prodotto che diventa un tamaño (revisione M2)', () => {
  it('esce dai complementi degli altri e perde i suoi; gli elenchi si rinumerano', async () => {
    const owner = await createCatalogItem(shop.owner, piece('BOUQUET', 'Ramo con Globo'));
    const [first, balloon, last] = [
      await accessory(shop, 'Tarjeta'),
      await accessory(shop, 'Globo metálico'),
      await accessory(shop, 'Moño'),
    ];
    for (const item of [first, balloon, last]) {
      await addCatalogExtra(shop.owner, owner.id, { extraItemId: item.id });
    }
    // Un ramo con un suo complemento, che diventerà un tamaño di un altro ramo.
    const loose = await createCatalogItem(shop.owner, piece('BOUQUET', 'Ramo Suelto'));
    await addCatalogExtra(shop.owner, loose.id, { extraItemId: first.id });

    const bigBalloons = await accessory(shop, 'Globos');
    await addCatalogSize(shop.owner, bigBalloons.id, {
      mode: 'link',
      label: 'Grande',
      mainLabel: 'Chico',
      existingItemId: balloon.id,
    });
    expect(await storedOrder(owner.id)).toEqual([
      [first.id, 0],
      [last.id, 1],
    ]);
    const target = await createCatalogItem(shop.owner, piece('BOUQUET', 'Ramo Grande'));
    await addCatalogSize(shop.owner, target.id, {
      mode: 'link',
      label: 'Grande',
      mainLabel: 'Chico',
      existingItemId: loose.id,
    });
    expect(await storedOrder(loose.id)).toEqual([]);
    expect((await getCatalogExtras(shop.owner, loose.id)).role).toBe('size');
    // Il registro dice quanti collegamenti sono andati via, senza testi.
    const sizeAdded = (await auditOf(shop, bigBalloons.id)).find(
      (row) => row.action === 'catalog_item.size_added',
    );
    expect(sizeAdded?.metadata).toMatchObject({ mode: 'link', extrasRemoved: 1 });
  });
});

describe('ordine e «Quitar»', () => {
  it('le frecce spostano di un posto; ai bordi resta com’è; «Quitar» rinumera', async () => {
    const owner = await createCatalogItem(shop.owner, piece('BOUQUET', 'Ramo Ordenado'));
    const [a, b, c] = [
      await accessory(shop, 'Orden A'),
      await accessory(shop, 'Orden B'),
      await accessory(shop, 'Orden C'),
    ];
    for (const item of [a, b, c]) {
      await addCatalogExtra(shop.owner, owner.id, { extraItemId: item.id });
    }
    await moveCatalogItemExtra(shop.owner, owner.id, c.id, 'earlier');
    expect(await storedOrder(owner.id)).toEqual([
      [a.id, 0],
      [c.id, 1],
      [b.id, 2],
    ]);
    await moveCatalogItemExtra(shop.owner, owner.id, a.id, 'earlier');
    await moveCatalogItemExtra(shop.owner, owner.id, b.id, 'later');
    expect((await storedOrder(owner.id)).map(([id]) => id)).toEqual([a.id, c.id, b.id]);
    await expect(
      moveCatalogItemExtra(shop.owner, owner.id, a.id, 'sideways'),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      moveCatalogItemExtra(shop.owner, owner.id, globo.id, 'later'),
    ).rejects.toBeInstanceOf(NotFoundError);

    await removeCatalogExtra(shop.owner, owner.id, a.id);
    expect(await storedOrder(owner.id)).toEqual([
      [c.id, 0],
      [b.id, 1],
    ]);
    // Il prodotto tolto resta nel catalogo com'era.
    expect((await getCatalogExtras(shop.owner, owner.id)).candidates.map((x) => x.id)).toContain(
      a.id,
    );
    await expect(removeCatalogExtra(shop.owner, owner.id, a.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    const audit = await auditOf(shop, owner.id);
    expect(audit.map((row) => row.action)).toEqual([
      'catalog_item.created',
      'catalog_item.extra_added',
      'catalog_item.extra_added',
      'catalog_item.extra_added',
      // Le frecce non vanno nel registro.
      'catalog_item.extra_removed',
    ]);
    expect(audit.at(-1)?.metadata).toMatchObject({ extraName: 'Orden A', extraItemId: a.id });
  });

  it('un complemento archiviato resta nell’elenco con il suo stato', async () => {
    const owner = await createCatalogItem(shop.owner, piece('PLANT', 'Potos'));
    const vela = await accessory(shop, 'Vela');
    await addCatalogExtra(shop.owner, owner.id, { extraItemId: vela.id });
    await setCatalogItemArchived(shop.owner, vela.id, true);
    expect((await getCatalogExtras(shop.owner, owner.id)).extras).toMatchObject([
      { id: vela.id, status: 'ARCHIVED' },
    ]);
    // Un prodotto archiviato non prende complementi nuovi.
    await setCatalogItemArchived(shop.owner, owner.id, true);
    expect((await getCatalogExtras(shop.owner, owner.id)).canAdd).toBe(false);
    await expect(
      addCatalogExtra(shop.owner, owner.id, { extraItemId: globo.id }),
    ).rejects.toMatchObject({ reason: 'catalog_extra_not_allowed' });
  });
});

describe('cosa vede chi compra (revisione M2)', () => {
  it('fuori dal negozio o esaurito non si vede; un gruppo di tamaños solo se sono tutti esauriti', async () => {
    const owner = await createCatalogItem(shop.owner, piece('BOUQUET', 'Ramo Visibles'));
    const online = (name: string) =>
      createCatalogItem(shop.owner, piece('ACCESSORY', name, { priceMinor: 9000, isOnline: true }));
    const shown = await online('Tarjeta grande');
    const soldOut = await online('Oso agotado');
    const offline = await accessory(shop, 'Caja sin tienda');
    const group = await online('Globo número');
    await addCatalogSize(shop.owner, group.id, {
      mode: 'copy',
      label: 'Grande',
      mainLabel: 'Chico',
      priceMinor: 15_000,
    });
    for (const extra of [shown, soldOut, offline, group]) {
      await addCatalogExtra(shop.owner, owner.id, { extraItemId: extra.id });
    }
    await setCatalogItemAvailability(shop.owner, soldOut.id, 'OUT_OF_STOCK');
    // Il principale esaurito, ma il tamaño «Grande» c'è: in vetrina il gruppo si vede.
    await setCatalogItemAvailability(shop.owner, group.id, 'OUT_OF_STOCK');

    const tab = await getCatalogExtras(shop.owner, owner.id);
    expect(tab.extras.map((extra) => [extra.id, extra.shownInStore])).toEqual([
      [shown.id, true],
      [soldOut.id, false],
      [offline.id, false],
      [group.id, true],
    ]);
  });
});

describe('chi li cambia', () => {
  it('lo staff vede la scheda ma non aggiunge, non toglie e non sposta', async () => {
    const tab = await getCatalogExtras(shop.staff, ramo.id);
    expect(tab).toMatchObject({ role: 'owner', canWrite: false, canAdd: false, candidates: [] });
    expect(tab.extras.length).toBeGreaterThan(0);
    await expect(
      addCatalogExtra(shop.staff, ramo.id, { extraItemId: globo.id }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(removeCatalogExtra(shop.staff, ramo.id, florero.id)).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(
      moveCatalogItemExtra(shop.staff, ramo.id, florero.id, 'later'),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('A↔B: i prodotti di un’altra fioreria rispondono 404 con l’evento, e lì niente cambia', async () => {
    await addCatalogExtra(other.owner, ramoB.id, { extraItemId: floreroB.id });
    // Un florero di B come complemento di un ramo di A.
    await expect(
      addCatalogExtra(shop.owner, ramo.id, { extraItemId: floreroB.id }),
    ).rejects.toBeInstanceOf(NotFoundError);
    // Un florero di A sul ramo di B, la scheda, «Quitar» e le frecce su B.
    await expect(
      addCatalogExtra(shop.owner, ramoB.id, { extraItemId: florero.id }),
    ).rejects.toBeInstanceOf(NotFoundError);
    await expect(getCatalogExtras(shop.owner, ramoB.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(removeCatalogExtra(shop.owner, ramoB.id, floreroB.id)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(
      moveCatalogItemExtra(shop.owner, ramoB.id, floreroB.id, 'later'),
    ).rejects.toBeInstanceOf(NotFoundError);

    for (const id of [floreroB.id, ramoB.id]) {
      const events = await securityEventsFor(id);
      expect(events.length, id).toBeGreaterThan(0);
      expect(events[0]!.metadata).toMatchObject({
        actorTenantId: shop.owner.tenantId,
        targetTenantId: other.owner.tenantId,
      });
    }
    expect((await getCatalogExtras(other.owner, ramoB.id)).extras.map((x) => x.id)).toEqual([
      floreroB.id,
    ]);
    expect((await getCatalogExtras(shop.owner, ramo.id)).extras.map((x) => x.id)).not.toContain(
      floreroB.id,
    );
  });
});

describe('«Confezione a mazzo» nelle Impostazioni del negozio', () => {
  it('spenta di default; accesa con il prezzo e la carta; il registro tiene i valori', async () => {
    const before = await getOnlineStoreSettings(shop.owner);
    expect(before.arrange).toMatchObject({ enabled: false, feeMinor: null, paperItemId: null });
    // Le carte attive fra cui scegliere, con i colori se sono almeno due.
    expect(before.arrange.papers).toEqual(
      expect.arrayContaining([{ id: papel.id, name: 'Papel coreano', colors: ['pink', 'white'] }]),
    );
    expect(before.arrange.papers.map((paper) => paper.id)).not.toContain(papelB.id);

    await updateStoreArrange(shop.manager, {
      enabled: true,
      feeMinor: 8000,
      paperItemId: papel.id,
    });
    expect((await getOnlineStoreSettings(shop.owner)).arrange).toMatchObject({
      enabled: true,
      feeMinor: 8000,
      paperItemId: papel.id,
    });
    // Lo stesso salvataggio due volte non scrive un'altra riga del registro.
    await updateStoreArrange(shop.owner, { enabled: true, feeMinor: 8000, paperItemId: papel.id });
    // Anche gratis, e senza carta.
    await updateStoreArrange(shop.owner, { enabled: true, feeMinor: 0, paperItemId: null });
    const audit = (await auditOf(shop, shop.owner.tenantId)).filter(
      (row) => row.action === 'store.arrange_updated',
    );
    expect(audit.map((row) => row.metadata)).toEqual([
      {
        changes: {
          enabled: { from: false, to: true },
          feeMinor: { from: null, to: 8000 },
          paperItemId: { from: null, to: papel.id },
        },
      },
      {
        changes: {
          feeMinor: { from: 8000, to: 0 },
          paperItemId: { from: papel.id, to: null },
        },
      },
    ]);
  });

  it('accesa vuole il prezzo; la carta dev’essere una carta attiva; lo staff no', async () => {
    await expect(
      updateStoreArrange(shop.owner, { enabled: true, feeMinor: null, paperItemId: null }),
    ).rejects.toMatchObject({ fieldErrors: { fee: 'required' } });
    await expect(
      updateStoreArrange(shop.owner, { enabled: false, feeMinor: -1, paperItemId: null }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      updateStoreArrange(shop.owner, { enabled: true, feeMinor: 100, paperItemId: globo.id }),
    ).rejects.toMatchObject({ fieldErrors: { paperItemId: 'invalid_option' } });
    const old = await createCatalogItem(shop.owner, piece('PACKAGING', 'Papel viejo'));
    await setCatalogItemArchived(shop.owner, old.id, true);
    await expect(
      updateStoreArrange(shop.owner, { enabled: true, feeMinor: 100, paperItemId: old.id }),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      updateStoreArrange(shop.staff, { enabled: false, feeMinor: null, paperItemId: null }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });

  it('A↔B: la carta di un’altra fioreria risponde 404 con l’evento, e niente cambia', async () => {
    const before = (await getOnlineStoreSettings(shop.owner)).arrange;
    await expect(
      updateStoreArrange(shop.owner, { enabled: true, feeMinor: 100, paperItemId: papelB.id }),
    ).rejects.toBeInstanceOf(NotFoundError);
    const events = await securityEventsFor(papelB.id);
    expect(events.length).toBeGreaterThan(0);
    expect(events[0]!.metadata).toMatchObject({
      actorTenantId: shop.owner.tenantId,
      targetTenantId: other.owner.tenantId,
    });
    expect((await getOnlineStoreSettings(shop.owner)).arrange).toEqual(before);
    expect((await getOnlineStoreSettings(other.owner)).arrange.enabled).toBe(false);
  });
});
