import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { disconnectDb, getDb, withSystemContext, withTenantContext } from '@floral/db';
import {
  ConflictError,
  ForbiddenError,
  NotFoundError,
  ValidationError,
  addCatalogSize,
  addRecipeLine,
  createCatalogItem,
  getCatalogItem,
  getCatalogSizes,
  getRecipe,
  listCatalogItems,
  removeCatalogSize,
  renameCatalogSize,
  setCatalogItemArchived,
  setCatalogItemFeatured,
  setCatalogItemOnline,
  setCatalogItemsOnline,
  updateCatalogItem,
  updateRecipeDetails,
  updateRecipeLineOptions,
  type CatalogItemDto,
} from '../src/index';
import { createTestShop, itemInput, type TestShop } from '../src/testing';

/** I tamaños di un prodotto (marketplace M2-1, ADR-091). */

let shop: TestShop;
let other: TestShop;
let paper: CatalogItemDto;
let sponge: CatalogItemDto;

const db = getDb();

beforeAll(async () => {
  shop = await createTestShop('Florería tamaños');
  other = await createTestShop('Florería B tamaños');
  paper = await createCatalogItem(
    shop.owner,
    itemInput({
      type: 'PACKAGING',
      name: 'Papel coreano',
      saleUnit: 'PIECE',
      variety: null,
      colors: ['pink', 'white'],
      priceMinor: 1500,
    }),
  );
  sponge = await createCatalogItem(
    shop.owner,
    itemInput({
      type: 'PACKAGING',
      name: 'Espuma',
      saleUnit: 'PIECE',
      variety: null,
      colors: [],
      priceMinor: 500,
    }),
  );
});

afterAll(async () => {
  await disconnectDb();
});

function bouquet(name: string, overrides: Record<string, unknown> = {}) {
  return itemInput({
    type: 'BOUQUET',
    name,
    saleUnit: 'PIECE',
    variety: null,
    colors: ['pink'],
    priceMinor: 59_000,
    ...overrides,
  });
}

/** Un ramo con la ricetta: carta a colore scelto, spugna nascosta in «Incluye», manodopera. */
async function bouquetWithRecipe(ctx: TestShop, name: string) {
  const item = await createCatalogItem(ctx.owner, bouquet(name));
  await addRecipeLine(ctx.owner, item.id, { ingredientItemId: paper.id, quantity: 1 });
  await addRecipeLine(ctx.owner, item.id, { ingredientItemId: sponge.id, quantity: 1 });
  await updateRecipeDetails(ctx.owner, item.id, {
    laborCostMinor: 8000,
    styleTags: ['romántico'],
    notes: 'Atar con rafia',
    substitutionPolicy: 'SIMILAR_ALLOWED',
  });
  const recipe = await getRecipe(ctx.owner, item.id);
  const [paperLine, spongeLine] = recipe.lines;
  await updateRecipeLineOptions(ctx.owner, item.id, paperLine!.id, {
    customerPicksColor: true,
    showOnline: true,
  });
  await updateRecipeLineOptions(ctx.owner, item.id, spongeLine!.id, {
    customerPicksColor: false,
    showOnline: false,
  });
  return item;
}

async function auditActions(entityId: string): Promise<string[]> {
  const entries = await withTenantContext(db, shop.owner, (tx) =>
    tx.auditLog.findMany({
      where: { tenantId: shop.owner.tenantId, entityId },
      orderBy: { createdAt: 'asc' },
    }),
  );
  return entries.map((entry) => entry.action);
}

async function securityEventsFor(entityId: string) {
  return withSystemContext(db, { reason: 'test: read security events' }, (tx) =>
    tx.auditLog.findMany({
      where: { tenantId: null, entityId, action: 'security.cross_tenant_access_attempt' },
    }),
  );
}

describe('«Aggiungi un tamaño»', () => {
  it('copia: prezzo nuovo, ricetta con le caselle e la manodopera; il principale prende il nome', async () => {
    const main = await bouquetWithRecipe(shop, 'Ramo Clásico');
    const { sizeId } = await addCatalogSize(shop.manager, main.id, {
      mode: 'copy',
      label: 'Mediano',
      mainLabel: 'Chico',
      priceMinor: 89_000,
    });
    const size = await getCatalogItem(shop.owner, sizeId);
    expect(size).toMatchObject({
      name: 'Ramo Clásico · Mediano',
      sizeLabel: 'Mediano',
      sizeOf: { id: main.id, name: 'Ramo Clásico' },
      priceMinor: 89_000,
      // Il costo di un tamaño si compila: non è quello del principale.
      costMinor: null,
      colors: ['pink'],
      isOnline: false,
      occasions: [],
      coverPhotoId: null,
    });
    expect((await getCatalogItem(shop.owner, main.id)).sizeLabel).toBe('Chico');
    expect((await getCatalogItem(shop.owner, main.id)).activeSizeCount).toBe(1);

    const recipe = await getRecipe(shop.owner, sizeId);
    expect(recipe.laborCostMinor).toBe(8000);
    expect(recipe.substitutionPolicy).toBe('SIMILAR_ALLOWED');
    expect(
      recipe.lines.map((line) => ({
        ingredient: line.ingredient.name,
        picks: line.customerPicksColor,
        shown: line.showOnline,
      })),
    ).toEqual([
      { ingredient: 'Papel coreano', picks: true, shown: true },
      { ingredient: 'Espuma', picks: false, shown: false },
    ]);
    expect(await auditActions(main.id)).toContain('catalog_item.size_added');

    const sizes = await getCatalogSizes(shop.staff, main.id);
    expect(sizes).toMatchObject({ role: 'main', members: 2, limit: 5, canWrite: false });
    expect(sizes.sizes.map((row) => row.sizeLabel)).toEqual(['Mediano']);
    // Dalla scheda del tamaño si vede il suo gruppo.
    expect(await getCatalogSizes(shop.owner, sizeId)).toMatchObject({
      role: 'size',
      main: { id: main.id, sizeLabel: 'Chico' },
    });
  });

  it('collega un prodotto che hai già: esce da negozio, evidenza e occasioni', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Rosa', { isOnline: true }));
    const big = await createCatalogItem(
      shop.owner,
      bouquet('Ramo Rosa grande', { isOnline: true, occasions: ['LOVE'], priceMinor: 129_000 }),
    );
    await setCatalogItemFeatured(shop.owner, big.id, true);
    const before = await getCatalogSizes(shop.owner, main.id);
    expect(before.role).toBe('standalone');
    expect(before.linkCandidates.map((candidate) => candidate.id)).toContain(big.id);

    await addCatalogSize(shop.owner, main.id, {
      mode: 'link',
      label: 'Grande',
      mainLabel: 'Chico',
      existingItemId: big.id,
    });
    expect(await getCatalogItem(shop.owner, big.id)).toMatchObject({
      name: 'Ramo Rosa · Grande',
      sizeOf: { id: main.id },
      priceMinor: 129_000,
      isOnline: false,
      featured: false,
      occasions: [],
    });
  });

  it('non si collega: un altro tipo, un tamaño, il principale stesso, un archiviato', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Lila'));
    const plant = await createCatalogItem(
      shop.owner,
      itemInput({ type: 'PLANT', name: 'Monstera', saleUnit: 'PIECE', variety: null }),
    );
    const archived = await createCatalogItem(shop.owner, bouquet('Ramo viejo'));
    await setCatalogItemArchived(shop.owner, archived.id, true);
    const otherMain = await createCatalogItem(shop.owner, bouquet('Ramo Sol'));
    const { sizeId } = await addCatalogSize(shop.owner, otherMain.id, {
      mode: 'copy',
      label: 'Grande',
      mainLabel: 'Chico',
      priceMinor: 1,
    });
    for (const existingItemId of [plant.id, sizeId, main.id, archived.id, otherMain.id]) {
      await expect(
        addCatalogSize(shop.owner, main.id, {
          mode: 'link',
          label: 'Grande',
          mainLabel: 'Chico',
          existingItemId,
        }),
      ).rejects.toMatchObject({ reason: 'catalog_size_not_linkable' });
    }
    // Niente è cambiato: il principale non ha preso il nome.
    expect((await getCatalogItem(shop.owner, main.id)).sizeLabel).toBeNull();
  });

  it('le regole del gruppo: nome unico, nome del principale, al massimo 5, tipo e stato', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Mix'));
    await expect(
      addCatalogSize(shop.owner, main.id, {
        mode: 'copy',
        label: 'Mediano',
        mainLabel: null,
        priceMinor: 1,
      }),
    ).rejects.toMatchObject({ fieldErrors: { mainLabel: 'required' } });
    await addCatalogSize(shop.owner, main.id, {
      mode: 'copy',
      label: 'Mediano',
      mainLabel: 'Chico',
      priceMinor: 2,
    });
    for (const label of ['MEDIANO', 'chico']) {
      await expect(
        addCatalogSize(shop.owner, main.id, {
          mode: 'copy',
          label,
          mainLabel: null,
          priceMinor: 3,
        }),
      ).rejects.toMatchObject({ fieldErrors: { label: 'size_label_taken' } });
    }
    for (const label of ['Grande', 'Extra', 'Jumbo']) {
      await addCatalogSize(shop.owner, main.id, {
        mode: 'copy',
        label,
        mainLabel: null,
        priceMinor: 4,
      });
    }
    await expect(
      addCatalogSize(shop.owner, main.id, {
        mode: 'copy',
        label: 'Sexto',
        mainLabel: null,
        priceMinor: 5,
      }),
    ).rejects.toMatchObject({ reason: 'catalog_size_group_full' });
    expect((await getCatalogSizes(shop.owner, main.id)).canAdd).toBe(false);

    // Un tamaño di un tamaño, un fiore a stelo, un principale archiviato: no.
    const [size] = (await getCatalogSizes(shop.owner, main.id)).sizes;
    await expect(
      addCatalogSize(shop.owner, size!.id, {
        mode: 'copy',
        label: 'X',
        mainLabel: 'Y',
        priceMinor: 1,
      }),
    ).rejects.toMatchObject({ reason: 'catalog_size_not_allowed' });
    const rose = await createCatalogItem(shop.owner, itemInput({ name: 'Rosa sola' }));
    await expect(
      addCatalogSize(shop.owner, rose.id, {
        mode: 'copy',
        label: 'Docena',
        mainLabel: 'Una',
        priceMinor: 1,
      }),
    ).rejects.toMatchObject({ reason: 'catalog_size_not_allowed' });
    const gone = await createCatalogItem(shop.owner, bouquet('Ramo archivado'));
    await setCatalogItemArchived(shop.owner, gone.id, true);
    await expect(
      addCatalogSize(shop.owner, gone.id, {
        mode: 'copy',
        label: 'Mediano',
        mainLabel: 'Chico',
        priceMinor: 1,
      }),
    ).rejects.toMatchObject({ reason: 'catalog_size_main_archived' });
    // L'input non fidato si rivalida nel servizio.
    await expect(
      addCatalogSize(shop.owner, main.id, {
        mode: 'copy',
        label: 'Neg',
        mainLabel: null,
        priceMinor: -1,
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('il tamaño nel catalogo', () => {
  it('nome, negozio e occasioni li decide il principale; il nome lo segue', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Nube'));
    const { sizeId } = await addCatalogSize(shop.owner, main.id, {
      mode: 'copy',
      label: 'Grande',
      mainLabel: 'Chico',
      priceMinor: 99_000,
    });
    // Anche chi manda il modulo con il negozio acceso e le occasioni: restano del gruppo.
    const updated = await updateCatalogItem(
      shop.owner,
      sizeId,
      bouquet('Ramo Nube', { isOnline: true, occasions: ['LOVE'], priceMinor: 101_000 }),
    );
    expect(updated).toMatchObject({
      name: 'Ramo Nube · Grande',
      isOnline: false,
      occasions: [],
      priceMinor: 101_000,
    });
    await expect(setCatalogItemOnline(shop.owner, sizeId, true)).rejects.toBeInstanceOf(
      ValidationError,
    );
    const bulk = await setCatalogItemsOnline(shop.owner, [main.id, sizeId], true);
    expect(bulk).toEqual({ changed: 1, skipped: 1 });
    // «Negozio online: no» non mostra i tamaños (non si accendono da soli).
    const offline = await listCatalogItems(shop.owner, { online: 'no', q: 'Ramo Nube' });
    expect(offline.items.map((item) => item.id)).not.toContain(sizeId);

    // Il principale cambia nome: il tamaño lo segue.
    await updateCatalogItem(shop.owner, main.id, bouquet('Ramo Nube Blanca', { isOnline: true }));
    expect((await getCatalogItem(shop.owner, sizeId)).name).toBe('Ramo Nube Blanca · Grande');
  });

  it('«Cambia il nome» del tamaño e del principale, senza doppioni', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Luna'));
    const { sizeId } = await addCatalogSize(shop.owner, main.id, {
      mode: 'copy',
      label: 'Mediano',
      mainLabel: 'Chico',
      priceMinor: 1,
    });
    await renameCatalogSize(shop.owner, sizeId, { label: 'Grande' });
    expect(await getCatalogItem(shop.owner, sizeId)).toMatchObject({
      name: 'Ramo Luna · Grande',
      sizeLabel: 'Grande',
    });
    await renameCatalogSize(shop.owner, main.id, { label: 'Pequeño' });
    expect(await getCatalogItem(shop.owner, main.id)).toMatchObject({
      name: 'Ramo Luna',
      sizeLabel: 'Pequeño',
    });
    await expect(renameCatalogSize(shop.owner, sizeId, { label: 'pequeño' })).rejects.toMatchObject(
      { fieldErrors: { label: 'size_label_taken' } },
    );
    const alone = await createCatalogItem(shop.owner, bouquet('Ramo solo'));
    await expect(renameCatalogSize(shop.owner, alone.id, { label: 'X' })).rejects.toMatchObject({
      reason: 'catalog_size_not_allowed',
    });
  });

  it('salvando la scheda di un tamaño mentre cambia nome vale il nome nuovo (revisione M2)', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Gara'));
    const { sizeId } = await addCatalogSize(shop.owner, main.id, {
      mode: 'copy',
      label: 'Mediano',
      mainLabel: 'Chico',
      priceMinor: 80_000,
    });
    let saving: Promise<CatalogItemDto> | null = null;
    // Un «Cambia nome» che tiene il principale bloccato mentre arriva il salvataggio della scheda.
    await withTenantContext(db, shop.owner, async (tx) => {
      await tx.$queryRaw`SELECT "id" FROM "CatalogItem" WHERE "id" = ${main.id}::uuid FOR UPDATE`;
      saving = updateCatalogItem(shop.owner, sizeId, bouquet('Ramo Gara', { priceMinor: 82_000 }));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await tx.catalogItem.update({
        where: { id: sizeId },
        data: { sizeLabel: 'Grande', name: 'Ramo Gara · Grande' },
      });
    });
    expect(await saving!).toMatchObject({
      name: 'Ramo Gara · Grande',
      sizeLabel: 'Grande',
      priceMinor: 82_000,
    });
  });

  it('archiviando il principale si archiviano i tamaños, e tornano con lui', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Sol de tarde'));
    const add = (label: string) =>
      addCatalogSize(shop.owner, main.id, {
        mode: 'copy',
        label,
        mainLabel: label === 'Mediano' ? 'Chico' : null,
        priceMinor: 1,
      });
    const { sizeId: medium } = await add('Mediano');
    const { sizeId: large } = await add('Grande');
    // Grande archiviato prima, da solo: resta archiviato quando il principale torna.
    await setCatalogItemArchived(shop.owner, large, true);
    await setCatalogItemArchived(shop.owner, main.id, true);
    expect((await getCatalogItem(shop.owner, medium)).status).toBe('ARCHIVED');
    // Un tamaño non torna con il principale archiviato.
    await expect(setCatalogItemArchived(shop.owner, medium, false)).rejects.toMatchObject({
      reason: 'catalog_size_main_archived',
    });
    await setCatalogItemArchived(shop.owner, main.id, false);
    expect((await getCatalogItem(shop.owner, medium)).status).toBe('ACTIVE');
    expect((await getCatalogItem(shop.owner, large)).status).toBe('ARCHIVED');
    // Il nome di Grande è stato preso intanto: non torna con un doppione.
    await add('grande');
    await expect(setCatalogItemArchived(shop.owner, large, false)).rejects.toMatchObject({
      reason: 'catalog_size_label_taken',
    });
  });

  it('un tamaño archiviato torna solo se il gruppo ha posto', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Pleno'));
    const ids: string[] = [];
    for (const [index, label] of ['B', 'C', 'D', 'E'].entries()) {
      const { sizeId } = await addCatalogSize(shop.owner, main.id, {
        mode: 'copy',
        label,
        mainLabel: index === 0 ? 'A' : null,
        priceMinor: 1,
      });
      ids.push(sizeId);
    }
    await setCatalogItemArchived(shop.owner, ids[0]!, true);
    await addCatalogSize(shop.owner, main.id, {
      mode: 'copy',
      label: 'F',
      mainLabel: null,
      priceMinor: 1,
    });
    await expect(setCatalogItemArchived(shop.owner, ids[0]!, false)).rejects.toMatchObject({
      reason: 'catalog_size_group_full',
    });
  });

  it('«Togli dai tamaños»: torna da solo; con l’ultimo il principale perde il nome', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Brisa'));
    const { sizeId: first } = await addCatalogSize(shop.owner, main.id, {
      mode: 'copy',
      label: 'Mediano',
      mainLabel: 'Chico',
      priceMinor: 1,
    });
    const { sizeId: second } = await addCatalogSize(shop.owner, main.id, {
      mode: 'copy',
      label: 'Grande',
      mainLabel: null,
      priceMinor: 2,
    });
    await removeCatalogSize(shop.owner, first);
    expect(await getCatalogItem(shop.owner, first)).toMatchObject({
      name: 'Ramo Brisa · Mediano',
      sizeOf: null,
      sizeLabel: null,
      isOnline: false,
    });
    // Un tamaño archiviato tiene ancora il gruppo (e il nome del principale).
    await setCatalogItemArchived(shop.owner, second, true);
    expect((await getCatalogItem(shop.owner, main.id)).sizeLabel).toBe('Chico');
    await removeCatalogSize(shop.owner, second);
    expect((await getCatalogItem(shop.owner, main.id)).sizeLabel).toBeNull();
    expect(await auditActions(main.id)).toContain('catalog_item.size_removed');
    await expect(removeCatalogSize(shop.owner, main.id)).rejects.toMatchObject({
      reason: 'catalog_size_not_allowed',
    });
  });

  it('lo staff vede i tamaños ma non li cambia', async () => {
    const main = await createCatalogItem(shop.owner, bouquet('Ramo Staff'));
    await expect(
      addCatalogSize(shop.staff, main.id, {
        mode: 'copy',
        label: 'Mediano',
        mainLabel: 'Chico',
        priceMinor: 1,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(renameCatalogSize(shop.staff, main.id, { label: 'X' })).rejects.toBeInstanceOf(
      ForbiddenError,
    );
    await expect(removeCatalogSize(shop.staff, main.id)).rejects.toBeInstanceOf(ForbiddenError);
    await expect(getCatalogSizes(shop.staff, main.id)).resolves.toMatchObject({ canAdd: false });
  });
});

describe('tamaños: isolamento A ↔ B', () => {
  it('un prodotto di un’altra fioreria risponde 404 con l’evento, e non cambia niente', async () => {
    const mainB = await createCatalogItem(other.owner, bouquet('Ramo de B'));
    const { sizeId: sizeB } = await addCatalogSize(other.owner, mainB.id, {
      mode: 'copy',
      label: 'Mediano',
      mainLabel: 'Chico',
      priceMinor: 1,
    });
    const looseB = await createCatalogItem(other.owner, bouquet('Ramo suelto de B'));
    const mainA = await createCatalogItem(shop.owner, bouquet('Ramo de A'));

    // Un tamaño aggiunto al principale di B.
    await expect(
      addCatalogSize(shop.owner, mainB.id, {
        mode: 'copy',
        label: 'Grande',
        mainLabel: null,
        priceMinor: 1,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    // Un prodotto di B collegato come tamaño di A.
    await expect(
      addCatalogSize(shop.owner, mainA.id, {
        mode: 'link',
        label: 'Grande',
        mainLabel: 'Chico',
        existingItemId: looseB.id,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    // Nome cambiato, tamaño tolto e scheda letta su B.
    await expect(renameCatalogSize(shop.owner, sizeB, { label: 'X' })).rejects.toBeInstanceOf(
      NotFoundError,
    );
    await expect(removeCatalogSize(shop.owner, sizeB)).rejects.toBeInstanceOf(NotFoundError);
    await expect(getCatalogSizes(shop.owner, mainB.id)).rejects.toBeInstanceOf(NotFoundError);

    for (const id of [mainB.id, looseB.id, sizeB]) {
      const events = await securityEventsFor(id);
      expect(events.length, id).toBeGreaterThan(0);
      expect(events[0]!.metadata).toMatchObject({
        actorTenantId: shop.owner.tenantId,
        targetTenantId: other.owner.tenantId,
      });
    }
    // In B niente è cambiato, e A non ha preso il nome di tamaño.
    expect(await getCatalogItem(other.owner, sizeB)).toMatchObject({
      sizeLabel: 'Mediano',
      sizeOf: { id: mainB.id },
    });
    expect((await getCatalogItem(other.owner, looseB.id)).sizeOf).toBeNull();
    expect((await getCatalogItem(shop.owner, mainA.id)).sizeLabel).toBeNull();
  });
});

describe('le caselle della ricetta (M2-1)', () => {
  it('il colore a scelta: due colori, al massimo 3 righe; «Incluye» si spegne', async () => {
    const item = await createCatalogItem(shop.owner, bouquet('Ramo caselle'));
    const ribbons = [];
    for (const name of ['Listón A', 'Listón B', 'Listón C', 'Listón D']) {
      ribbons.push(
        await createCatalogItem(
          shop.owner,
          itemInput({
            type: 'ACCESSORY',
            name,
            saleUnit: 'PIECE',
            variety: null,
            colors: ['white', 'gold'],
          }),
        ),
      );
    }
    for (const ribbon of ribbons) {
      await addRecipeLine(shop.owner, item.id, { ingredientItemId: ribbon.id, quantity: 1 });
    }
    await addRecipeLine(shop.owner, item.id, { ingredientItemId: sponge.id, quantity: 1 });
    const lines = (await getRecipe(shop.owner, item.id)).lines;
    const spongeLine = lines.find((line) => line.ingredient.id === sponge.id)!;
    expect(spongeLine).toMatchObject({ canPickColor: false, showOnline: true });
    expect(lines[0]).toMatchObject({
      canPickColor: true,
      customerPicksColor: false,
      ingredient: { colors: ['white', 'gold'] },
    });
    // La spugna ha un colore solo: niente scelta.
    await expect(
      updateRecipeLineOptions(shop.owner, item.id, spongeLine.id, {
        customerPicksColor: true,
        showOnline: true,
      }),
    ).rejects.toMatchObject({ reason: 'recipe_color_needs_colors' });
    const ribbonLines = lines.filter((line) => line.ingredient.id !== sponge.id);
    for (const line of ribbonLines.slice(0, 3)) {
      await updateRecipeLineOptions(shop.owner, item.id, line.id, {
        customerPicksColor: true,
        showOnline: true,
      });
    }
    await expect(
      updateRecipeLineOptions(shop.owner, item.id, ribbonLines[3]!.id, {
        customerPicksColor: true,
        showOnline: true,
      }),
    ).rejects.toBeInstanceOf(ConflictError);
    await updateRecipeLineOptions(shop.owner, item.id, spongeLine.id, {
      customerPicksColor: false,
      showOnline: false,
    });
    const after = (await getRecipe(shop.owner, item.id)).lines;
    expect(after.filter((line) => line.customerPicksColor)).toHaveLength(3);
    expect(after.find((line) => line.id === spongeLine.id)?.showOnline).toBe(false);
    expect(await auditActions(spongeLine.id)).toContain('recipe.line_options_updated');

    await expect(
      updateRecipeLineOptions(shop.staff, item.id, spongeLine.id, {
        customerPicksColor: false,
        showOnline: true,
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      updateRecipeLineOptions(shop.owner, item.id, spongeLine.id, { showOnline: 'on' }),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('isolamento A ↔ B: la riga di un’altra fioreria risponde 404 con l’evento', async () => {
    const itemB = await createCatalogItem(other.owner, bouquet('Ramo receta B'));
    const ribbonB = await createCatalogItem(
      other.owner,
      itemInput({
        type: 'ACCESSORY',
        name: 'Listón B',
        saleUnit: 'PIECE',
        colors: ['red', 'gold'],
      }),
    );
    await addRecipeLine(other.owner, itemB.id, { ingredientItemId: ribbonB.id, quantity: 1 });
    const [lineB] = (await getRecipe(other.owner, itemB.id)).lines;
    await expect(
      updateRecipeLineOptions(shop.owner, itemB.id, lineB!.id, {
        customerPicksColor: true,
        showOnline: true,
      }),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect((await securityEventsFor(lineB!.id)).length).toBeGreaterThan(0);
    expect((await getRecipe(other.owner, itemB.id)).lines[0]?.customerPicksColor).toBe(false);
  });
});
