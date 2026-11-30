'use server';

/**
 * Server action del catalogo: validano l'input con gli schemi del dominio e delegano al servizio
 * di @floral/core, che ricontrolla permessi e fioreria. Contesto, errori, pagine da ricaricare e
 * messaggi: `runTenantAction` (lib/tenant-action.ts). Gli argomenti legati con .bind() arrivano
 * dal client: non sono affidabili.
 */
import { z } from 'zod';
import {
  addCatalogExtra,
  addCatalogSize,
  addRecipeLine,
  createCatalogItem,
  moveCatalogItemExtra,
  removeCatalogExtra,
  removeCatalogSize,
  removeRecipeLine,
  renameCatalogSize,
  setCatalogItemArchived,
  setCatalogItemFeatured,
  setCatalogItemOnline,
  setCatalogItemsInDesigner,
  setCatalogItemsOnline,
  updateCatalogItem,
  updateRecipeDetails,
  updateRecipeLineOptions,
  updateRecipeLineQuantity,
} from '@floral/core';
import {
  allowsPhotos,
  catalogExtraFormSchema,
  catalogItemFormSchema,
  catalogSizeFormSchema,
  catalogSizeLabelFormSchema,
  recipeDetailsFormSchema,
  recipeLineFormSchema,
  recipeLineOptionsFormSchema,
  requiredInteger,
  RECIPE_LIMITS,
} from '@floral/domain';
import type { ActionState } from '@/lib/action-state';
import { parseForm } from '@/lib/form-data';
import { runTenantAction, section } from '@/lib/tenant-action';

export async function createItemAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const input = parseForm(catalogItemFormSchema(ctx.currency), formData, ['colors', 'occasions']);
    const { id } = await createCatalogItem(ctx, input);
    // Creazione guidata: poi la foto (se il tipo ne ha) e il passo finale.
    return {
      revalidate: routes.catalog.list(),
      redirectTo: allowsPhotos(input.type)
        ? routes.catalog.added(id)
        : routes.catalog.added(id, { step: 'done' }),
    };
  });
}

export async function updateItemAction(
  slug: string,
  itemId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const input = parseForm(catalogItemFormSchema(ctx.currency), formData, ['colors', 'occasions']);
    await updateCatalogItem(ctx, itemId, input);
    return { revalidate: section(routes.catalog.list()), success: 'common.changesSaved' };
  });
}

export async function setArchivedAction(
  slug: string,
  itemId: string,
  archived: boolean,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await setCatalogItemArchived(ctx, itemId, archived);
    return {
      revalidate: section(routes.catalog.list()),
      success: archived ? 'catalog.form.archived' : 'catalog.form.restored',
    };
  });
}

export async function addRecipeLineAction(
  slug: string,
  bouquetId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await addRecipeLine(ctx, bouquetId, parseForm(recipeLineFormSchema, formData));
    return { revalidate: routes.catalog.item(bouquetId), success: 'recipe.lineAdded' };
  });
}

const quantityForm = z.object({
  quantity: requiredInteger({ min: 1, max: RECIPE_LIMITS.quantityMax }),
});

export async function updateRecipeLineAction(
  slug: string,
  bouquetId: string,
  lineId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { quantity } = parseForm(quantityForm, formData);
    await updateRecipeLineQuantity(ctx, bouquetId, lineId, quantity);
    return { revalidate: routes.catalog.item(bouquetId), success: 'recipe.lineUpdated' };
  });
}

export async function removeRecipeLineAction(
  slug: string,
  bouquetId: string,
  lineId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeRecipeLine(ctx, bouquetId, lineId);
    return { revalidate: routes.catalog.item(bouquetId), success: 'recipe.lineRemoved' };
  });
}

export async function updateRecipeDetailsAction(
  slug: string,
  bouquetId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateRecipeDetails(
      ctx,
      bouquetId,
      parseForm(recipeDetailsFormSchema(ctx.currency), formData),
    );
    return { revalidate: routes.catalog.item(bouquetId), success: 'recipe.detailsSaved' };
  });
}

/**
 * Stella «In evidenza» dell'elenco del catalogo (M1): il valore arriva dal pulsante premuto
 * (`featured=on|off`); il servizio ricontrolla permessi, prodotto online e il limite di 8.
 */
export async function setItemFeaturedAction(
  slug: string,
  itemId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const featured = formData.get('featured') === 'on';
    await setCatalogItemFeatured(ctx, itemId, featured);
    return {
      revalidate: [section(routes.catalog.list()), routes.settings.store],
      success: featured ? 'catalog.featuredOn' : 'catalog.featuredOff',
    };
  });
}

/**
 * Interruttore "Tienda en línea" dell'elenco del catalogo: il valore arriva dal pulsante premuto
 * (`online=on|off`); il servizio ricontrolla permessi, tipo e stato del prodotto.
 */
export async function setItemOnlineAction(
  slug: string,
  itemId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const online = formData.get('online') === 'on';
    await setCatalogItemOnline(ctx, itemId, online);
    return {
      // Anche "Mi tienda en línea": conta i prodotti visibili e dice se si può pubblicare.
      revalidate: [section(routes.catalog.list()), routes.settings.store],
      success: online ? 'catalog.onlineShown' : 'catalog.onlineHidden',
    };
  });
}

/**
 * «Mostra nel negozio» / «Togli dal negozio» per i prodotti scelti nel Catalogo (M1-2): gli ID e
 * il pulsante premuto arrivano dal client; il servizio ricontrolla tutto e dice quanti ne ha
 * cambiati e quanti ha saltato.
 */
export async function setItemsOnlineAction(
  slug: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const online = formData.get('online') === 'on';
    const ids = formData.getAll('itemId').map(String);
    const { changed, skipped } = await setCatalogItemsOnline(ctx, ids, online);
    return {
      revalidate: [section(routes.catalog.list()), routes.settings.store],
      success: (t) =>
        [
          t(online ? 'catalog.bulk.shown' : 'catalog.bulk.hidden', { count: changed }),
          skipped > 0 ? t('catalog.bulk.skipped', { count: skipped }) : null,
        ]
          .filter(Boolean)
          .join(' '),
    };
  });
}

/**
 * «Offri in "Disegna il tuo ramo"» / «Togli» (M9-1, ADR-092) per i prodotti scelti nel Catalogo: due
 * azioni legate (`offered`), perché il pulsante della barra cambia l'azione del modulo e il suo
 * valore non arriva. Gli ID arrivano dal client; il servizio ricontrolla permessi, piano, tipi,
 * foto e il limite dei 150, e dice quanti ne ha saltati.
 */
export async function setItemsInDesignerAction(
  slug: string,
  offered: boolean,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const ids = formData.getAll('itemId').map(String);
    const { changed, skipped } = await setCatalogItemsInDesigner(ctx, ids, offered === true);
    return {
      // La sezione comprende le pagine dei prodotti; le Impostazioni contano gli offerti.
      revalidate: [section(routes.catalog.list()), routes.settings.store],
      success: (t) =>
        [
          t(offered ? 'catalog.designer.offeredCount' : 'catalog.designer.removedCount', {
            count: changed,
          }),
          skipped > 0 ? t('catalog.designer.skipped', { count: skipped }) : null,
        ]
          .filter(Boolean)
          .join(' '),
    };
  });
}

/** La stessa scelta dalla pagina di un prodotto (M9-1): `offered` legato dal client, ricontrollato. */
export async function setItemInDesignerAction(
  slug: string,
  itemId: string,
  offered: boolean,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { changed } = await setCatalogItemsInDesigner(ctx, [itemId], offered === true);
    return {
      revalidate: [section(routes.catalog.list()), routes.settings.store],
      success:
        changed === 0 && offered
          ? 'catalog.designer.cannotOffer'
          : offered
            ? 'catalog.designer.offered'
            : 'catalog.designer.removed',
    };
  });
}

/**
 * «Aggiungi una misura» (M2-1): una copia del prodotto con il prezzo nuovo o un prodotto che la
 * fioreria ha già. Il servizio ricontrolla permessi, fioreria, tipo, gruppo e nomi.
 */
export async function addCatalogSizeAction(
  slug: string,
  mainId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await addCatalogSize(ctx, mainId, parseForm(catalogSizeFormSchema(ctx.currency), formData));
    return { revalidate: section(routes.catalog.list()), success: 'catalog.sizes.added' };
  });
}

/** «Cambia nome» di una misura (o del principale del gruppo). */
export async function renameCatalogSizeAction(
  slug: string,
  itemId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await renameCatalogSize(ctx, itemId, parseForm(catalogSizeLabelFormSchema, formData));
    return { revalidate: section(routes.catalog.list()), success: 'catalog.sizes.renamed' };
  });
}

/** «Togli dalle misure»: il prodotto torna da solo. */
export async function removeCatalogSizeAction(
  slug: string,
  sizeId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeCatalogSize(ctx, sizeId);
    return { revalidate: section(routes.catalog.list()), success: 'catalog.sizes.removed' };
  });
}

/** «Agregar complemento» (M2-2): un accessorio o un florero da proporre con questo prodotto. */
export async function addCatalogExtraAction(
  slug: string,
  itemId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await addCatalogExtra(ctx, itemId, parseForm(catalogExtraFormSchema, formData));
    return { revalidate: section(routes.catalog.list()), success: 'catalog.extras.added' };
  });
}

/** «Togli» un complemento: il prodotto resta nel catalogo com'è. */
export async function removeCatalogExtraAction(
  slug: string,
  itemId: string,
  extraItemId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeCatalogExtra(ctx, itemId, extraItemId);
    return { revalidate: section(routes.catalog.list()), success: 'catalog.extras.removed' };
  });
}

/** Le frecce dei complementi: prima o dopo (il servizio rifiuta ogni altro valore). */
export async function moveCatalogExtraAction(
  slug: string,
  itemId: string,
  extraItemId: string,
  move: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await moveCatalogItemExtra(ctx, itemId, extraItemId, move);
    return { revalidate: section(routes.catalog.list()), success: 'catalog.extras.moved' };
  });
}

/** Le due caselle di una riga della ricetta (M2-1): colore a scelta e «Incluye». */
export async function updateRecipeLineOptionsAction(
  slug: string,
  bouquetId: string,
  lineId: string,
  _prev: ActionState,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await updateRecipeLineOptions(
      ctx,
      bouquetId,
      lineId,
      parseForm(recipeLineOptionsFormSchema, formData),
    );
    return { revalidate: routes.catalog.item(bouquetId), success: 'recipe.optionsSaved' };
  });
}
