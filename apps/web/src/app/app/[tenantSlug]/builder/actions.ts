'use server';

/**
 * Server action del Diseñador. Il client invia solo ID, quantità e dettagli: prezzi, costi e
 * disponibilità sono riletti e ricalcolati dal servizio (@floral/core). Contesto, errori, pagine
 * da ricaricare e messaggi: `runTenantAction`.
 */
import {
  addBouquetPhoto,
  deleteBouquetConfiguration,
  removeBouquetPhoto,
  requestBouquetPreview,
  saveBouquetConfiguration,
  setBouquetConfigurationArchived,
  setDesignCover,
} from '@floral/core';
import type { ActionState } from '@/lib/action-state';
import { runTenantAction, section } from '@/lib/tenant-action';
import { uploadedBytes } from '@/lib/uploads';

export async function saveDesignAction(
  slug: string,
  configurationId: string | null,
  _prev: ActionState,
  payload: unknown,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { id } = await saveBouquetConfiguration(ctx, payload, configurationId ?? undefined);
    return {
      revalidate: section(routes.builder.list()),
      // Un disegno nuovo si apre nella sua pagina; uno esistente resta dov'è, con il toast.
      redirectTo: configurationId === null ? routes.builder.design(id, { saved: true }) : undefined,
      success: 'builder.editor.saved',
    };
  });
}

export async function setDesignArchivedAction(
  slug: string,
  configurationId: string,
  archived: boolean,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await setBouquetConfigurationArchived(ctx, configurationId, archived);
    return { revalidate: section(routes.builder.list()), success: 'common.changesSaved' };
  });
}

/**
 * "Eliminar" (confermato nella finestra): via il disegno e le sue foto generate, solo se nessun
 * preventivo lo usa (ADR-051). Si torna alla lista, che lo conferma con un avviso.
 */
export async function deleteDesignAction(
  slug: string,
  configurationId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await deleteBouquetConfiguration(ctx, configurationId);
    return {
      revalidate: section(routes.builder.list()),
      redirectTo: routes.builder.list({ deleted: true }),
    };
  });
}

/**
 * Foto vera del ramo (ADR-052), una per richiesta: il servizio ricontrolla permessi, piano,
 * disegno e immagine. Con la casella di "Mis ramos" la foto entra anche lì (con il consenso).
 */
export async function uploadDesignPhotoAction(
  slug: string,
  configurationId: string,
  formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    const { addedToReferences } = await addBouquetPhoto(
      ctx,
      configurationId,
      await uploadedBytes(formData),
      { addToReferences: formData.get('addToReferences') },
    );
    return {
      revalidate: addedToReferences
        ? [routes.builder.design(configurationId), routes.builder.references]
        : routes.builder.design(configurationId),
    };
  });
}

/** Toglie la foto vera dal disegno: i preventivi che la mostrano la conservano. */
export async function removeDesignPhotoAction(
  slug: string,
  configurationId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await removeBouquetPhoto(ctx, configurationId);
    return { revalidate: routes.builder.design(configurationId), success: 'builder.photo.removed' };
  });
}

/**
 * "Generar otra versión": una foto nuova dello stesso ramo anche se ce n'è già una (1 credito,
 * confermato nella finestra). I preventivi già creati tengono la loro immagine.
 */
export async function requestAnotherPreviewAction(
  slug: string,
  configurationId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await requestBouquetPreview(ctx, configurationId, new Date(), { anotherVersion: true });
    return {
      revalidate: routes.builder.design(configurationId),
      success: 'builder.preview.anotherRequested',
    };
  });
}

/** Richiede l'anteprima AI del disegno salvato: credito e cache gestiti dal servizio. */
export async function requestPreviewAction(
  slug: string,
  configurationId: string,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await requestBouquetPreview(ctx, configurationId);
    return {
      revalidate: routes.builder.design(configurationId),
      success: 'builder.preview.requested',
    };
  });
}

/**
 * «Usa come copertina» (la foto vera o un'immagine dell'IA) e «Torna automatica» (`AUTO`), ADR-098.
 * Tipo e immagine arrivano dal browser: il servizio ricontrolla permessi, piano, fioreria e che
 * l'immagine sia dei fiori di adesso.
 */
export async function setDesignCoverAction(
  slug: string,
  configurationId: string,
  kind: 'AUTO' | 'PHOTO' | 'AI',
  jobId: string | null,
  _prev: ActionState,
  _formData: FormData,
): Promise<ActionState> {
  return runTenantAction(slug, async ({ ctx, routes }) => {
    await setDesignCover(ctx, configurationId, { kind, jobId });
    return {
      // La copertina si vede nel disegno, nelle sue versioni e nell'elenco dei disegni.
      revalidate: section(routes.builder.list()),
      success: kind === 'AUTO' ? 'builder.cover.resetDone' : 'builder.cover.chosen',
    };
  });
}
