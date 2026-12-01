/**
 * Anteprime AI del Bouquet Builder [AI-BQ-05, BQ-02, BILL-01] — ADR-024, ADR-025.
 *
 *  - Su richiesta, per un disegno SALVATO: la composizione è riletta dal catalogo attuale.
 *  - Cache per fioreria: un ramo identico già generato (o in generazione) dalla stessa
 *    fioreria si riusa per qualsiasi cliente senza consumare crediti. Mai fra fiorerie.
 *  - Quota: prima le anteprime incluse nel mese, poi gli extra sbloccati dalla piattaforma;
 *    il credito si prenota all'accodamento e si consuma solo se l'immagine riesce.
 *  - Tetto di spesa mensile della piattaforma controllato prima di accodare.
 *  - L'immagine è illustrativa: non modifica prezzo, distinta o preventivi.
 *  - Anteprima esatta (ADR-034): se ogni fiore contato ha una foto senza fondo, il boceto
 *    (esatto per costruzione) è gratis e immediato; la foto realistica nasce dalle stesse foto dei
 *    fiori (v9; fino alla v8 dal boceto) e si mostra solo se un modello di visione ritrova gli
 *    stessi numeri.
 */
import { createHash } from 'node:crypto';
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AI_PREVIEW_PROMPT_VERSION,
  AUDIT_ACTIONS,
  EXACT_PREVIEW_LIMITS,
  SKETCH_LIMITS,
  exactPreviewPlan,
  flowersWithoutSpecies,
  type ExactPreviewBlocker,
  type PreviewMode,
  aiQuotaPeriod,
  buildPreviewSpec,
  canonicalPreviewInput,
  canonicalSketchInput,
  computeAiQuota,
  designCompositionKey,
  countMismatchSummary,
  isBouquetPreviewSpec,
  isUuid,
  toContainerShape,
  type AiQuota,
  type BouquetPreviewSpec,
  type CountMismatchSummary,
} from '@floral/domain';
import { fitsMonthlyAiBudget } from '../ai/budget';
import { getFlowerCounter } from '../ai/flower-counter';
import { getAiProvider, type AiImageProvider } from '../ai/providers';
import { SketchUnavailableError, renderSketchForTenant } from '../ai/sketch-source';
import { notifyAiWorker } from '../ai/signal';
import { notFound, recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import { readPlatformSwitchesTx } from '../platform-switches';
import { requireEntitlement, tenantEntitlementsTx } from './billing';
import {
  componentsOf,
  loadComponents,
  type ComponentItem,
  type PricedComponent,
} from './builder-internals';
import { thumbnailOf } from '../media/images';
import { readStoredImage } from '../media/stored-files';
import { logger } from '../logger';

export type AiPreviewStatus = 'QUEUED' | 'RUNNING' | 'SUCCEEDED' | 'FAILED';

export interface AiPreviewDto {
  readonly jobId: string;
  readonly status: AiPreviewStatus;
  /** Immagine simulata (solo sviluppo/test): la UI lo dichiara sempre. */
  readonly simulated: boolean;
  /** true se l'immagine esisteva già per lo stesso ramo (nessun credito consumato). */
  readonly reused: boolean;
  /** true se l'immagine ha usato lo stile di "Mis ramos" (descritto a parole, ADR-032). */
  readonly styled: boolean;
  /** EXACT: foto realistica dalle foto dei fiori, con i numeri verificati (ADR-034); PROMPT: a parole. */
  readonly mode: PreviewMode;
  /** Numero di fiori ricontrollato da un modello di visione; null = non verificato. */
  readonly verified: boolean | null;
  readonly errorCode: string | null;
  /**
   * Foto scartata perché i fiori non coincidono (`count_mismatch`): cosa ha contato il controllo
   * nell'ultima foto, per dire al fiorista perché non si mostra. null negli altri casi.
   */
  readonly countCheck: CountMismatchSummary | null;
  /**
   * In corso ma fermo: la funzione che lo faceva si è interrotta (lease scaduto) e il lavoro aspetta
   * che la coda lo riprenda. Con le immagini in pausa (ADR-099) la coda non prende niente: la pagina
   * non lo aspetta finché non si riprende.
   */
  readonly stalled: boolean;
  readonly createdAt: Date;
  readonly finishedAt: Date | null;
}

export interface AiQuotaDto extends AiQuota {
  readonly periodStart: Date;
  readonly periodEnd: Date;
}

export interface BouquetPreviewStateDto {
  /** false = nessun provider configurato: la funzione non si mostra (mai finta). */
  readonly available: boolean;
  /**
   * La piattaforma ha messo in pausa le immagini con l'IA (ADR-099): niente richieste nuove, le
   * immagini già fatte o in corso restano.
   */
  readonly paused: boolean;
  readonly simulated: boolean;
  readonly quota: AiQuotaDto | null;
  readonly preview: AiPreviewDto | null;
  /** Il disegno contiene componenti non più disponibili: va rivisto prima dell'anteprima. */
  readonly outdated: boolean;
  /** Modalità della prossima richiesta per il disegno così com'è (null se superato). */
  readonly mode: PreviewMode | null;
  /** Troppe foto realistiche scartate per conteggi diversi: niente nuovi tentativi. */
  readonly retryLimitReached: boolean;
  /**
   * L'ultima richiesta di "otra versión" non è riuscita: si mostra ancora l'immagine precedente
   * (e il credito non è stato consumato).
   */
  readonly anotherVersionFailed: boolean;
}

export interface BouquetSketchPlanDto {
  /** true = il boceto esatto si può disegnare (e la foto realistica userà gli stessi ritagli). */
  readonly eligible: boolean;
  readonly reason: ExactPreviewBlocker | 'outdated' | null;
  readonly stems: number;
  readonly maxStems: number;
  /** Fiori contati senza foto senza fondo, per portare il fiorista alla scheda giusta. */
  readonly missing: readonly { readonly id: string; readonly name: string }[];
  /**
   * Fiori di cui la foto realistica non saprebbe la specie (né specie collegata né nome
   * chiaro): avviso con il link alla scheda, non blocca.
   */
  readonly withoutSpecies: readonly { readonly id: string; readonly name: string }[];
  /** Cambia quando cambia il boceto (per l'URL dell'immagine); null se non disegnabile. */
  readonly version: string | null;
}

const FEATURE = 'BOUQUET_PREVIEW' as const;
const IN_FLIGHT = ['QUEUED', 'RUNNING'] as const;

function previewHash(spec: BouquetPreviewSpec, provider: AiImageProvider): string {
  return createHash('sha256')
    .update(canonicalPreviewInput(spec, { provider: provider.id, model: provider.model }))
    .digest('hex');
}

/** Come è nata un'immagine: esatta o a parole, conteggio verificato, simulata, con lo stile. */
export function previewImageFacts(job: {
  readonly provider: string | null;
  readonly input: Prisma.JsonValue | null;
  readonly output: Prisma.JsonValue | null;
}): { mode: PreviewMode; verified: boolean | null; simulated: boolean; styled: boolean } {
  const output = job.output as { styleApplied?: unknown; verified?: unknown } | null;
  const input = job.input as { mode?: unknown } | null;
  return {
    mode: input?.mode === 'EXACT' ? 'EXACT' : 'PROMPT',
    verified: typeof output?.verified === 'boolean' ? output.verified : null,
    simulated: job.provider === 'simulated',
    styled: output?.styleApplied === true,
  };
}

function toDto(
  job: {
    id: string;
    status: string;
    provider: string | null;
    errorCode: string | null;
    input: Prisma.JsonValue | null;
    output: Prisma.JsonValue | null;
    lockedUntil: Date | null;
    createdAt: Date;
    finishedAt: Date | null;
  },
  reused: boolean,
  now: Date = new Date(),
): AiPreviewDto {
  const facts = previewImageFacts(job);
  const status: AiPreviewStatus =
    job.status === 'CANCELLED' ? 'FAILED' : (job.status as AiPreviewStatus);
  return {
    jobId: job.id,
    status,
    simulated: facts.simulated,
    reused,
    styled: facts.styled,
    mode: facts.mode,
    verified: facts.verified,
    errorCode: job.errorCode,
    countCheck:
      job.errorCode === 'count_mismatch' && isBouquetPreviewSpec(job.input)
        ? countMismatchSummary(job.input, job.output)
        : null,
    stalled:
      status === 'RUNNING' && job.lockedUntil !== null && job.lockedUntil.getTime() < now.getTime(),
    createdAt: job.createdAt,
    finishedAt: job.finishedAt,
  };
}

/** Saldo del tenant nel mese corrente (in transazione: serve anche per prenotare). */
function quotaFor(tx: TransactionClient, ctx: TenantContext, now: Date): Promise<AiQuotaDto> {
  return aiQuotaForTenantTx(tx, ctx, now);
}

/**
 * Saldo delle immagini di una fioreria nel mese (del suo fuso): incluse nel piano e usate, extra
 * sbloccati e usati. Senza una persona (anche il pannello della piattaforma, ADR-099), nella
 * transazione già aperta nel contesto di quella fioreria (o di sistema).
 */
export async function aiQuotaForTenantTx(
  tx: TransactionClient,
  tenant: { readonly tenantId: string; readonly timezone: string },
  now: Date = new Date(),
): Promise<AiQuotaDto> {
  const entitlements = await tenantEntitlementsTx(tx, tenant.tenantId);
  const period = aiQuotaPeriod(tenant.timezone, now);
  const base = { tenantId: tenant.tenantId, feature: FEATURE };
  const inPeriod = { createdAt: { gte: period.start, lt: period.end } };
  const includedDone = await tx.aiJob.aggregate({
    where: { ...base, ...inPeriod, quotaSource: 'INCLUDED', status: 'SUCCEEDED' },
    _sum: { usageUnits: true },
  });
  const includedPending = await tx.aiJob.count({
    where: { ...base, ...inPeriod, quotaSource: 'INCLUDED', status: { in: [...IN_FLIGHT] } },
  });
  const extraDone = await tx.aiJob.aggregate({
    where: { ...base, quotaSource: 'EXTRA', status: 'SUCCEEDED' },
    _sum: { usageUnits: true },
  });
  const extraPending = await tx.aiJob.count({
    where: { ...base, quotaSource: 'EXTRA', status: { in: [...IN_FLIGHT] } },
  });
  const granted = await tx.aiCreditGrant.aggregate({
    where: { tenantId: tenant.tenantId, feature: FEATURE },
    _sum: { units: true },
  });
  return {
    ...computeAiQuota({
      includedPerPeriod: entitlements.aiPreviewsPerMonth,
      includedUsed: (includedDone._sum.usageUnits ?? 0) + includedPending,
      extraGranted: granted._sum.units ?? 0,
      extraUsed: (extraDone._sum.usageUnits ?? 0) + extraPending,
    }),
    periodStart: period.start,
    periodEnd: period.end,
  };
}

/** Solo il nome inglese: senza traduzione il prompt usa l'etichetta del catalogo. */
function englishName(names: Prisma.JsonValue | undefined): string | null {
  if (!names || typeof names !== 'object' || Array.isArray(names)) return null;
  const value = (names as Record<string, unknown>)['en-US'];
  return typeof value === 'string' && value.trim() ? value : null;
}

/** Nome comune e ritagli degli articoli di uno o più rami, letti una volta. */
interface SpecLookups {
  readonly commonNames: ReadonlyMap<string, string | null>;
  readonly cutoutsByItem: ReadonlyMap<string, readonly string[]>;
}

/**
 * Il nome comune dalla tassonomia e fino a 3 ritagli pronti per fiori e verde, di frente per
 * primi, per tutti gli articoli dei componenti (anche di più disegni insieme). Nel contesto della
 * fioreria.
 */
async function loadSpecLookupsTx(
  tx: TransactionClient,
  tenantId: string,
  components: readonly PricedComponent[],
): Promise<SpecLookups> {
  const itemIds = [...new Set(components.map((component) => component.item.id))];
  // Nome comune dalla tassonomia globale (leggibile da tutti, ADR-014).
  const taxonomy =
    itemIds.length > 0
      ? await tx.catalogItem.findMany({
          where: { tenantId, id: { in: itemIds } },
          select: { id: true, canonicalFlower: { select: { names: true } } },
        })
      : [];
  // Foto senza fondo per il boceto (ADR-034): di frente se c'è, poi le altre viste.
  const sketchableIds = [
    ...new Set(
      components
        .filter((component) => component.role === 'FLOWER' || component.role === 'FOLIAGE')
        .map((component) => component.item.id),
    ),
  ];
  const cutouts =
    sketchableIds.length > 0
      ? await tx.catalogItemPhoto.findMany({
          where: {
            tenantId,
            catalogItemId: { in: sketchableIds },
            status: 'ACTIVE',
            cutoutStatus: 'READY',
          },
          select: { id: true, catalogItemId: true },
          orderBy: [{ view: 'asc' }, { sortOrder: 'asc' }, { createdAt: 'asc' }, { id: 'asc' }],
        })
      : [];
  // Fino a 3 angolazioni per prodotto: la prima è la principale, le altre si alternano.
  const cutoutsByItem = new Map<string, string[]>();
  for (const photo of cutouts) {
    const list = cutoutsByItem.get(photo.catalogItemId) ?? [];
    if (list.length < 3) list.push(photo.id);
    cutoutsByItem.set(photo.catalogItemId, list);
  }
  return {
    commonNames: new Map(taxonomy.map((row) => [row.id, englishName(row.canonicalFlower?.names)])),
    cutoutsByItem,
  };
}

/** La descrizione del ramo dai componenti verificati e dalle letture fatte prima. */
function specFromLookups(
  components: readonly PricedComponent[],
  lookups: SpecLookups,
  options: {
    readonly style: Parameters<typeof buildPreviewSpec>[0]['style'];
    readonly size: Parameters<typeof buildPreviewSpec>[0]['size'];
  },
): BouquetPreviewSpec {
  return buildPreviewSpec({
    style: options.style,
    size: options.size,
    components: components.map((component) => ({
      catalogItemId: component.item.id,
      role: component.role,
      quantity: component.quantity,
      name: component.item.name,
      variety: component.item.variety,
      saleUnit: component.item.saleUnit,
      // Carta o nastro: solo il colore scelto (cambia anche la chiave di cache).
      colors: component.color ? [component.color] : component.item.colors,
      commonName: lookups.commonNames.get(component.item.id) ?? null,
      itemType: component.item.type,
      // Contenitori (ADR-098): forma e misure per il boceto (fuori dalla chiave dell'IA).
      containerShape: toContainerShape(component.item.containerShape),
      widthCm: component.item.widthCm,
      heightCm: component.item.heightCm,
      cutoutPhotoId: lookups.cutoutsByItem.get(component.item.id)?.[0] ?? null,
      altCutoutPhotoIds: lookups.cutoutsByItem.get(component.item.id)?.slice(1) ?? [],
    })),
  });
}

/**
 * La descrizione del ramo (per il modello e per il boceto) dai componenti già verificati: il nome
 * comune dalla tassonomia e fino a 3 ritagli pronti per fiori e verde, di frente per primi. La usa
 * anche «Disegna il tuo ramo» (M9-1) per il boceto di chi compra. Da chiamare nel contesto della
 * fioreria.
 */
export async function previewSpecForComponentsTx(
  tx: TransactionClient,
  tenantId: string,
  components: readonly PricedComponent[],
  options: {
    readonly style: Parameters<typeof buildPreviewSpec>[0]['style'];
    readonly size: Parameters<typeof buildPreviewSpec>[0]['size'];
  },
): Promise<BouquetPreviewSpec> {
  return specFromLookups(components, await loadSpecLookupsTx(tx, tenantId, components), options);
}

/**
 * Composizione attuale del disegno salvato → descrizione per il modello (o null se superata).
 * Solo i disegni attivi, salvo `includeArchived` (un archiviato ripristinato rivede la sua foto).
 */
async function specForConfiguration(
  tx: TransactionClient,
  ctx: TenantContext,
  configurationId: string,
  options: { readonly includeArchived?: boolean } = {},
): Promise<{ id: string; spec: BouquetPreviewSpec | null } | null> {
  const config = await tx.bouquetConfiguration.findFirst({
    where: {
      id: configurationId,
      tenantId: ctx.tenantId,
      // I rami disegnati dai clienti nella vetrina (M9-1) non hanno l'anteprima del Designer.
      origin: 'SHOP',
      ...(options.includeArchived ? {} : { status: 'ACTIVE' as const }),
    },
    include: { lines: { where: { tenantId: ctx.tenantId } } },
  });
  if (!config) return null;
  try {
    const components = await loadComponents(
      tx,
      ctx,
      config.lines.map((line) => ({
        catalogItemId: line.catalogItemId,
        quantity: line.quantity,
        color: line.color,
      })),
    );
    return {
      id: config.id,
      spec: await previewSpecForComponentsTx(tx, ctx.tenantId, components, {
        style: config.style,
        size: config.size,
      }),
    };
  } catch (error) {
    if (error instanceof ValidationError) return { id: config.id, spec: null };
    throw error;
  }
}

/**
 * Foto di "Mis ramos" il cui stile accompagna l'anteprima (ADR-032): la prima caricata con lo
 * stesso stile del disegno, altrimenti la prima caricata in assoluto. Scelta stabile: nuove
 * foto non cambiano lo stile (né la cache) dei ramos già visti, finché questa resta attiva.
 */
async function selectStyleReference(
  tx: TransactionClient,
  ctx: TenantContext,
  style: BouquetPreviewSpec['style'],
): Promise<string | null> {
  return pickStyleReference(await loadStyleReferencesTx(tx, ctx), style);
}

function loadStyleReferencesTx(tx: TransactionClient, ctx: TenantContext) {
  return tx.styleReferencePhoto.findMany({
    where: { tenantId: ctx.tenantId, status: 'ACTIVE' },
    select: { id: true, style: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

function pickStyleReference(
  references: readonly { readonly id: string; readonly style: string | null }[],
  style: BouquetPreviewSpec['style'],
): string | null {
  const sameStyle = style ? references.find((reference) => reference.style === style) : undefined;
  return (sameStyle ?? references[0])?.id ?? null;
}

/** Descrizione del ramo con la foto di stile scelta (entra nella chiave di cache). */
async function styledSpec(
  tx: TransactionClient,
  ctx: TenantContext,
  spec: BouquetPreviewSpec,
): Promise<BouquetPreviewSpec> {
  return { ...spec, styleReferenceId: await selectStyleReference(tx, ctx, spec.style) };
}

/**
 * Modalità della richiesta: esatta se il provider sa partire da immagini (le foto dei fiori) e
 * ogni fiore contato ha il suo ritaglio. In modalità PROMPT i ritagli non cambiano l'immagine:
 * fuori dalla chiave.
 */
function withMode(spec: BouquetPreviewSpec, provider: AiImageProvider): BouquetPreviewSpec {
  if (provider.acceptsImages && exactPreviewPlan(spec).eligible) return { ...spec, mode: 'EXACT' };
  return {
    ...spec,
    mode: 'PROMPT',
    components: spec.components.map((component) => ({
      ...component,
      cutoutPhotoId: null,
      altCutoutPhotoIds: [],
    })),
  };
}

/** Costo stimato di una richiesta: una foto e, in modalità esatta, un controllo dei conteggi. */
function estimatedCostFor(spec: BouquetPreviewSpec, provider: AiImageProvider): number {
  const counter = spec.mode === 'EXACT' ? getFlowerCounter() : null;
  return provider.estimatedCostMicros + (counter?.estimatedCostMicros ?? 0);
}

/** Richieste già scartate per conteggi diversi, per lo stesso ramo. */
async function countMismatches(tx: TransactionClient, ctx: TenantContext, inputHash: string) {
  return tx.aiJob.count({
    where: {
      tenantId: ctx.tenantId,
      feature: FEATURE,
      inputHash,
      status: 'FAILED',
      errorCode: 'count_mismatch',
    },
  });
}

/** Un disegno con le sue righe e gli articoli già letti (stesso tenant, FK composita). */
export interface DesignForImages {
  readonly id: string;
  readonly style: BouquetPreviewSpec['style'];
  readonly size: BouquetPreviewSpec['size'];
  /** L'immagine scelta come copertina, se c'è: resta candidata anche dopo un cambio del modello. */
  readonly coverJobId?: string | null;
  readonly lines: readonly {
    readonly catalogItemId: string;
    readonly quantity: number;
    readonly color: string | null;
    readonly catalogItem: ComponentItem;
  }[];
}

export interface DesignImages {
  /** Le immagini RIUSCITE dei fiori di oggi (stessa composizione), dalla più nuova. */
  readonly jobIds: readonly string[];
}

const NO_IMAGES: DesignImages = { jobIds: [] };

/**
 * Le immagini della composizione di oggi di ogni disegno (ADR-098): quelle che possono fare da
 * copertina. Candidate: le immagini del disegno, quelle con la stessa chiave dell'anteprima di
 * adesso (la cache è per contenuto: anche di un disegno uguale) e la copertina scelta; valgono se
 * descrivono gli stessi fiori (`designCompositionKey`: articoli, quantità, colori, stile e misura).
 * Così un'altra foto di «Mis ramos», un modello o un prompt nuovi, o il generatore spento non
 * tolgono la copertina. Poche letture anche per una pagina intera dell'elenco.
 */
export async function currentDesignImagesTx(
  tx: TransactionClient,
  ctx: TenantContext,
  designs: readonly DesignForImages[],
): Promise<ReadonlyMap<string, DesignImages>> {
  const result = new Map<string, DesignImages>(designs.map((design) => [design.id, NO_IMAGES]));
  const prepared: { design: DesignForImages; components: PricedComponent[] }[] = [];
  for (const design of designs) {
    try {
      const byId = new Map(design.lines.map((line) => [line.catalogItemId, line.catalogItem]));
      prepared.push({ design, components: componentsOf(design.lines, byId) });
    } catch (error) {
      // Il catalogo è cambiato e il disegno non vale più: nessuna immagine «di oggi».
      if (!(error instanceof ValidationError)) throw error;
    }
  }
  if (prepared.length === 0) return result;
  const lookups = await loadSpecLookupsTx(
    tx,
    ctx.tenantId,
    prepared.flatMap((entry) => entry.components),
  );
  const provider = getAiProvider();
  const references = provider ? await loadStyleReferencesTx(tx, ctx) : [];
  const keys = new Map<string, { composition: string; hash: string | null }>();
  for (const { design, components } of prepared) {
    const spec = specFromLookups(components, lookups, { style: design.style, size: design.size });
    const styled = { ...spec, styleReferenceId: pickStyleReference(references, spec.style) };
    keys.set(design.id, {
      composition: designCompositionKey(spec),
      hash: provider ? previewHash(withMode(styled, provider), provider) : null,
    });
  }
  const hashes = [...new Set([...keys.values()].flatMap((key) => (key.hash ? [key.hash] : [])))];
  const covers = prepared.flatMap(({ design }) => (design.coverJobId ? [design.coverJobId] : []));
  const jobs = await tx.aiJob.findMany({
    where: {
      tenantId: ctx.tenantId,
      feature: FEATURE,
      status: 'SUCCEEDED',
      outputKey: { not: null },
      OR: [
        { bouquetConfigurationId: { in: [...keys.keys()] } },
        ...(hashes.length > 0 ? [{ inputHash: { in: hashes } }] : []),
        ...(covers.length > 0 ? [{ id: { in: covers } }] : []),
      ],
    },
    select: { id: true, bouquetConfigurationId: true, inputHash: true, input: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const compositionOf = new Map(
    jobs.map((job) => [
      job.id,
      isBouquetPreviewSpec(job.input) ? designCompositionKey(job.input) : null,
    ]),
  );
  for (const { design } of prepared) {
    const key = keys.get(design.id);
    if (!key) continue;
    result.set(design.id, {
      jobIds: jobs
        .filter(
          (job) =>
            (job.bouquetConfigurationId === design.id ||
              (key.hash !== null && job.inputHash === key.hash) ||
              job.id === design.coverJobId) &&
            compositionOf.get(job.id) === key.composition,
        )
        .map((job) => job.id),
    });
  }
  return result;
}

/**
 * Hash di un'anteprima la cui immagine è stata cancellata con il suo disegno (ADR-051): il job
 * resta per i crediti e i costi già spesi, ma con questo prefisso non fa più da cache.
 */
export const DELETED_PREVIEW_HASH_PREFIX = 'deleted:';

export interface ReleasedPreviews {
  /** Immagini da cancellare dall'archivio, DOPO il commit. */
  readonly deletedKeys: readonly string[];
  /** Immagini tenute: le usa un preventivo o un altro disegno identico. */
  readonly kept: number;
}

/**
 * Un altro disegno (attivo o archiviato) che OGGI compone lo stesso ramo del job e quindi ne
 * mostra l'immagine dalla cache per contenuto; null se nessuno (o senza generatore configurato).
 */
async function identicalDesignShowing(
  tx: TransactionClient,
  ctx: TenantContext,
  deletedId: string,
  job: { readonly inputHash: string; readonly input: Prisma.JsonValue },
): Promise<string | null> {
  const provider = getAiProvider();
  if (!provider || !isBouquetPreviewSpec(job.input)) return null;
  const spec = job.input;
  // Stessi articoli, quantità, stile e misura: condizione necessaria per lo stesso hash.
  const candidates = await tx.bouquetConfiguration.findMany({
    where: {
      tenantId: ctx.tenantId,
      id: { not: deletedId },
      origin: 'SHOP',
      style: spec.style,
      size: spec.size,
      AND: spec.components.map((component) => ({
        lines: {
          some: {
            tenantId: ctx.tenantId,
            catalogItemId: component.catalogItemId,
            quantity: component.quantity,
          },
        },
      })),
    },
    select: { id: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  for (const candidate of candidates) {
    const config = await specForConfiguration(tx, ctx, candidate.id, { includeArchived: true });
    if (!config?.spec) continue;
    const current = withMode(await styledSpec(tx, ctx, config.spec), provider);
    if (previewHash(current, provider) === job.inputHash) return candidate.id;
  }
  return null;
}

/**
 * Anteprime di un disegno che sta per essere eliminato (ADR-051), nella stessa transazione. I job
 * restano (i crediti e i costi già spesi non si restituiscono) ma si staccano dal disegno. Le
 * immagini si cancellano, tranne quelle che:
 *  - una riga di preventivo o di ordine mostra (conservano la loro foto);
 *  - un altro disegno identico mostra ora (la cache è per contenuto): passano a lui, che le
 *    cancellerà se un giorno viene eliminato.
 * Una generazione in corso blocca l'eliminazione: la sua immagine arriverebbe dopo.
 */
export async function releaseConfigurationPreviews(
  tx: TransactionClient,
  ctx: TenantContext,
  configurationId: string,
): Promise<ReleasedPreviews> {
  const jobs = await tx.aiJob.findMany({
    where: { tenantId: ctx.tenantId, bouquetConfigurationId: configurationId },
    select: { id: true, status: true, inputHash: true, input: true, outputKey: true },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
  if (jobs.some((job) => job.status === 'QUEUED' || job.status === 'RUNNING')) {
    throw new ConflictError('ai_preview_in_progress');
  }
  const withImage = jobs.filter(
    (job): job is typeof job & { outputKey: string } => job.outputKey !== null,
  );
  // Preventivi e ordini mostrano l'immagine con cui sono nati: quella resta (ADR-035, ADR-054).
  const shown = { tenantId: ctx.tenantId, previewJobId: { in: withImage.map((job) => job.id) } };
  const quoted = await tx.quoteLine.findMany({ where: shown, select: { previewJobId: true } });
  const ordered = await tx.orderLine.findMany({ where: shown, select: { previewJobId: true } });
  const inDocuments = new Set([...quoted, ...ordered].map((line) => line.previewJobId));
  // "Otra versión" dà più immagini con lo stesso hash: un solo controllo per hash.
  const heirs = new Map<string, string | null>();
  const deletedKeys: string[] = [];
  let kept = 0;
  for (const job of withImage) {
    if (!heirs.has(job.inputHash)) {
      heirs.set(job.inputHash, await identicalDesignShowing(tx, ctx, configurationId, job));
    }
    const heir = heirs.get(job.inputHash) ?? null;
    if (heir || inDocuments.has(job.id)) {
      kept++;
      await tx.aiJob.updateMany({
        where: { id: job.id, tenantId: ctx.tenantId },
        data: { bouquetConfigurationId: heir },
      });
      continue;
    }
    deletedKeys.push(job.outputKey);
    await tx.aiJob.updateMany({
      where: { id: job.id, tenantId: ctx.tenantId },
      data: {
        bouquetConfigurationId: null,
        outputKey: null,
        outputContentType: null,
        inputHash: `${DELETED_PREVIEW_HASH_PREFIX}${job.inputHash}`,
      },
    });
  }
  // Gli altri (falliti o annullati) restano con il loro hash: il limite di riprova vale ancora.
  await tx.aiJob.updateMany({
    where: { tenantId: ctx.tenantId, bouquetConfigurationId: configurationId },
    data: { bouquetConfigurationId: null },
  });
  return { deletedKeys, kept };
}

/**
 * Anteprima da mostrare per un ramo: la più recente riuscita o in corso (dopo "otra versión" la
 * nuova è in corso, poi riuscita), altrimenti l'ultimo fallimento.
 */
async function findPreview(tx: TransactionClient, ctx: TenantContext, inputHash: string) {
  const where = { tenantId: ctx.tenantId, feature: FEATURE, inputHash };
  return (
    (await tx.aiJob.findFirst({
      where: { ...where, status: { in: ['SUCCEEDED', ...IN_FLIGHT] } },
      orderBy: { createdAt: 'desc' },
    })) ?? (await tx.aiJob.findFirst({ where, orderBy: { createdAt: 'desc' } }))
  );
}

export function isAiPreviewAvailable(): boolean {
  return getAiProvider() !== null;
}

export async function getAiQuota(ctx: TenantContext): Promise<AiQuotaDto> {
  requirePermission(ctx, 'builder:use');
  return withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'bouquetBuilder', tx);
    return quotaFor(tx, ctx, new Date());
  });
}

/** Stato dell'anteprima per il disegno (così com'è salvato) e saldo del mese. */
export async function getBouquetPreview(
  ctx: TenantContext,
  configurationId: string,
): Promise<BouquetPreviewStateDto> {
  requirePermission(ctx, 'builder:use');
  if (!isUuid(configurationId)) throw new NotFoundError('BouquetConfiguration');
  const provider = getAiProvider();
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'bouquetBuilder', tx);
    const config = await specForConfiguration(tx, ctx, configurationId);
    if (!config) return null;
    const { aiImagesPaused: paused } = await readPlatformSwitchesTx(tx);
    if (!provider) {
      return {
        available: false,
        paused,
        simulated: false,
        quota: null,
        preview: null,
        outdated: false,
        mode: null,
        retryLimitReached: false,
        anotherVersionFailed: false,
      };
    }
    const quota = await quotaFor(tx, ctx, new Date());
    if (!config.spec) {
      return {
        available: true,
        paused,
        simulated: provider.simulated,
        quota,
        preview: null,
        outdated: true,
        mode: null,
        retryLimitReached: false,
        anotherVersionFailed: false,
      };
    }
    const spec = withMode(await styledSpec(tx, ctx, config.spec), provider);
    const inputHash = previewHash(spec, provider);
    const job = await findPreview(tx, ctx, inputHash);
    const latest = await tx.aiJob.findFirst({
      where: { tenantId: ctx.tenantId, feature: FEATURE, inputHash },
      orderBy: { createdAt: 'desc' },
      select: { id: true, status: true },
    });
    return {
      available: true,
      paused,
      simulated: provider.simulated,
      quota,
      preview: job ? toDto(job, job.bouquetConfigurationId !== configurationId) : null,
      outdated: false,
      mode: spec.mode ?? 'PROMPT',
      retryLimitReached:
        spec.mode === 'EXACT' &&
        (await countMismatches(tx, ctx, inputHash)) >= EXACT_PREVIEW_LIMITS.mismatchJobs,
      anotherVersionFailed:
        job?.status === 'SUCCEEDED' &&
        latest !== null &&
        latest.id !== job.id &&
        (latest.status === 'FAILED' || latest.status === 'CANCELLED'),
    };
  });
  if (!result) return notFound(ctx, 'BouquetConfiguration', configurationId);
  return result;
}

/**
 * Richiede l'anteprima del disegno salvato. Se esiste già (o è in corso) per lo stesso
 * ramo la restituisce senza consumare; altrimenti prenota un credito e accoda il job.
 * Con `anotherVersion` (pulsante "Generar otra versión", confermato dal fiorista) si genera una
 * foto nuova dello stesso ramo anche se ce n'è già una: prenota un credito come la prima. Se una
 * generazione è già in corso si restituisce quella: mai due crediti per lo stesso clic.
 */
export async function requestBouquetPreview(
  ctx: TenantContext,
  configurationId: string,
  now: Date = new Date(),
  options: { readonly anotherVersion?: boolean } = {},
): Promise<AiPreviewDto> {
  requirePermission(ctx, 'builder:use');
  if (!isUuid(configurationId)) throw new NotFoundError('BouquetConfiguration');
  const provider = getAiProvider();
  if (!provider) throw new ConflictError('ai_unavailable');

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'bouquetBuilder', tx);
    const config = await specForConfiguration(tx, ctx, configurationId);
    if (!config) return null;
    if (!config.spec) throw new ConflictError('builder_configuration_outdated');
    const spec = withMode(await styledSpec(tx, ctx, config.spec), provider);
    const inputHash = previewHash(spec, provider);
    const estimatedCostMicros = estimatedCostFor(spec, provider);

    // Serializza gli accodamenti: saldo del tenant e tetto della piattaforma coerenti
    // anche con richieste simultanee.
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('floral:ai-enqueue'))`;

    const existing = await findPreview(tx, ctx, inputHash);
    const inFlight = existing?.status === 'QUEUED' || existing?.status === 'RUNNING';
    if (inFlight || (existing?.status === 'SUCCEEDED' && !options.anotherVersion)) {
      return { job: existing, reused: true };
    }

    // Pausa della piattaforma (ADR-099): dopo il riuso, così l'immagine già fatta o in corso si
    // mostra ancora (senza crediti); niente di nuovo, nemmeno «Genera un'altra versione».
    if ((await readPlatformSwitchesTx(tx)).aiImagesPaused) throw new ConflictError('ai_paused');

    if (
      spec.mode === 'EXACT' &&
      (await countMismatches(tx, ctx, inputHash)) >= EXACT_PREVIEW_LIMITS.mismatchJobs
    ) {
      throw new ConflictError('preview_retry_limit');
    }

    const quota = await quotaFor(tx, ctx, now);
    if (!quota.nextSource) throw new ConflictError('ai_quota_exhausted');

    if (!(await fitsMonthlyAiBudget(tx, estimatedCostMicros, now))) {
      throw new ConflictError('ai_budget_reached');
    }

    const job = await tx.aiJob.create({
      data: {
        tenantId: ctx.tenantId,
        feature: FEATURE,
        status: 'QUEUED',
        requestedById: ctx.userId,
        bouquetConfigurationId: config.id,
        quotaSource: quota.nextSource,
        inputHash,
        input: spec as unknown as Prisma.InputJsonValue,
        provider: provider.id,
        model: provider.model,
        promptVersion: AI_PREVIEW_PROMPT_VERSION,
        estimatedCostMicros,
        runAfter: now,
      },
    });
    await recordAudit(tx, ctx, {
      action: AUDIT_ACTIONS.aiPreviewRequested,
      entityType: 'AiJob',
      entityId: job.id,
      metadata: {
        configurationId: config.id,
        quotaSource: quota.nextSource,
        mode: spec.mode,
        anotherVersion: options.anotherVersion === true,
      },
    });
    return { job, reused: false };
  });
  if (!result) return notFound(ctx, 'BouquetConfiguration', configurationId);
  if (!result.reused) notifyAiWorker();
  return toDto(result.job, result.reused);
}

/**
 * Byte dell'immagine generata, solo per il tenant che la possiede. `thumb` (ADR-098): la miniatura
 * per l'elenco dei disegni e «Tutte le versioni», ridotta al volo (il file di un ID non cambia: la
 * cache del browser la tiene).
 */
export async function getAiPreviewImage(
  ctx: TenantContext,
  jobId: string,
  variant: 'thumb' | 'full' = 'full',
): Promise<{ bytes: Uint8Array; contentType: string }> {
  requirePermission(ctx, 'builder:use');
  if (!isUuid(jobId)) throw new NotFoundError('AiJob');
  const job = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'bouquetBuilder', tx);
    return tx.aiJob.findFirst({
      where: { id: jobId, tenantId: ctx.tenantId, status: 'SUCCEEDED' },
      select: { outputKey: true, outputContentType: true },
    });
  });
  if (!job?.outputKey) return notFound(ctx, 'AiJob', jobId);
  const image = await readStoredImage(job.outputKey, job.outputContentType ?? 'image/png', 'AiJob');
  if (variant === 'full') return image;
  try {
    const thumb = await thumbnailOf(image.bytes);
    return { bytes: thumb.bytes, contentType: thumb.contentType };
  } catch (error) {
    // Un'immagine che non si sa ridurre si mostra com'è (è comunque nostra e già controllata).
    logger.warn({ err: error, jobId }, 'miniatura di un’anteprima non riuscita');
    return image;
  }
}

// -----------------------------------------------------------------------------
// Boceto esatto (ADR-034): gratis, immediato, esatto per costruzione
// -----------------------------------------------------------------------------

/**
 * Il `?v=` del boceto: cambia con il disegno (anche la sua versione) e con i ritagli rifatti (una
 * foto tiene il suo ID quando si riprova lo scontorno: conta quando è cambiata), mai con le foto
 * dell'IA.
 */
async function sketchVersionTx(
  tx: TransactionClient,
  ctx: TenantContext,
  spec: BouquetPreviewSpec,
): Promise<string> {
  const photoIds = [
    ...new Set(
      spec.components.flatMap((component) => [
        ...(component.cutoutPhotoId ? [component.cutoutPhotoId] : []),
        ...component.altCutoutPhotoIds,
      ]),
    ),
  ].sort();
  const photos =
    photoIds.length > 0
      ? await tx.catalogItemPhoto.findMany({
          where: { tenantId: ctx.tenantId, id: { in: photoIds } },
          select: { id: true, updatedAt: true },
        })
      : [];
  const revisions = Object.fromEntries(
    photos.map((photo) => [photo.id, photo.updatedAt.toISOString()]),
  );
  return createHash('sha256')
    .update(canonicalSketchInput(spec))
    .update(JSON.stringify(photoIds.map((id) => [id, revisions[id] ?? null])))
    .digest('hex')
    .slice(0, 16);
}

/** Si può disegnare il boceto del disegno salvato? Se no, perché e quali foto mancano. */
export async function getBouquetSketchPlan(
  ctx: TenantContext,
  configurationId: string,
): Promise<BouquetSketchPlanDto> {
  requirePermission(ctx, 'builder:use');
  if (!isUuid(configurationId)) throw new NotFoundError('BouquetConfiguration');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'bouquetBuilder', tx);
    const config = await specForConfiguration(tx, ctx, configurationId);
    if (!config) return null;
    if (!config.spec) {
      return {
        eligible: false,
        reason: 'outdated' as const,
        stems: 0,
        maxStems: SKETCH_LIMITS.maxStems,
        missing: [],
        withoutSpecies: [],
        version: null,
      };
    }
    const spec = config.spec;
    const plan = exactPreviewPlan(spec);
    const names = new Map(
      spec.components.map((component) => [component.catalogItemId, component.name]),
    );
    return {
      eligible: plan.eligible,
      reason: plan.eligible ? null : plan.reason,
      stems: plan.stems,
      maxStems: SKETCH_LIMITS.maxStems,
      missing: plan.missing.map((id) => ({ id, name: names.get(id) ?? '' })),
      withoutSpecies: flowersWithoutSpecies(spec).map((id) => ({ id, name: names.get(id) ?? '' })),
      version: plan.eligible ? await sketchVersionTx(tx, ctx, spec) : null,
    };
  });
  if (!result) return notFound(ctx, 'BouquetConfiguration', configurationId);
  return result;
}

/** PNG del boceto del disegno salvato (404 se non si può disegnare). */
export async function getBouquetSketch(
  ctx: TenantContext,
  configurationId: string,
): Promise<{ bytes: Uint8Array; contentType: 'image/png' }> {
  requirePermission(ctx, 'builder:use');
  if (!isUuid(configurationId)) throw new NotFoundError('BouquetConfiguration');
  const config = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'bouquetBuilder', tx);
    return specForConfiguration(tx, ctx, configurationId);
  });
  if (!config) return notFound(ctx, 'BouquetConfiguration', configurationId);
  if (!config.spec || !exactPreviewPlan(config.spec).eligible) {
    throw new NotFoundError('BouquetSketch');
  }
  try {
    const { png } = await renderSketchForTenant(ctx, config.spec);
    return { bytes: png, contentType: 'image/png' };
  } catch (error) {
    if (error instanceof SketchUnavailableError) throw new NotFoundError('BouquetSketch');
    throw error;
  }
}
