/**
 * Copertina e versioni di un disegno del Diseñador (ADR-098, PROPOSTO).
 *
 *  - La copertina è automatica (la foto vera, se no l'ultima immagine della composizione di oggi)
 *    o scelta dal fiorista fra la foto vera e le immagini della composizione di oggi. Una scelta
 *    che non vale più (foto tolta, fiori cambiati) torna automatica leggendo: nessuna scrittura.
 *  - «Tutte le versioni»: le immagini del disegno e della sua composizione di oggi (la cache è per
 *    contenuto, quindi anche quelle nate da un disegno uguale), dalla più nuova, al massimo 30.
 *  - Preventivi e ordini creati dal disegno copiano solo la copertina (`configurationLineDraft`).
 */
import { getDb, withTenantContext, type Prisma, type TransactionClient } from '@floral/db';
import {
  AUDIT_ACTIONS,
  DESIGN_VERSIONS_LIMIT,
  designCover,
  designCoverSchema,
  isUuid,
  toDesignCoverKind,
  toFieldErrors,
  type DesignCover,
  type PreviewMode,
} from '@floral/domain';
import { notFound, recordAudit } from '../audit';
import { requirePermission } from '../authorization';
import type { TenantContext } from '../context';
import { ConflictError, NotFoundError, ValidationError } from '../errors';
import {
  currentDesignImagesTx,
  previewImageFacts,
  type DesignForImages,
  type DesignImages,
} from './ai-previews';
import { requireEntitlement } from './billing';
import { componentSelect } from './builder-internals';

export type { DesignCover } from '@floral/domain';

/** Un disegno con la sua scelta di copertina e le righe con gli articoli. */
export interface DesignWithCover extends DesignForImages {
  readonly name: string;
  readonly coverKind: string | null;
  readonly coverJobId: string | null;
}

/** Le righe con gli articoli, come le vogliono le immagini «di oggi» (stesso tenant). */
export function designLinesInclude(tenantId: string) {
  return {
    lines: {
      where: { tenantId },
      include: { catalogItem: { select: componentSelect } },
      orderBy: [{ sortOrder: 'asc' as const }, { createdAt: 'asc' as const }],
    },
  } satisfies Prisma.BouquetConfigurationInclude;
}

/** Il disegno del Diseñador (mai uno della vetrina), anche archiviato se `active` è false. */
async function findDesignTx(
  tx: TransactionClient,
  ctx: TenantContext,
  configurationId: string,
  options: { readonly active: boolean },
): Promise<DesignWithCover | null> {
  return tx.bouquetConfiguration.findFirst({
    where: {
      id: configurationId,
      tenantId: ctx.tenantId,
      origin: 'SHOP',
      ...(options.active ? { status: 'ACTIVE' as const } : {}),
    },
    include: designLinesInclude(ctx.tenantId),
  });
}

/**
 * La copertina di ogni disegno (per l'elenco): la foto attiva in una lettura, le immagini «di
 * oggi» solo per i disegni che possono averne bisogno (senza foto, o con un'immagine scelta).
 */
export async function designCoversTx(
  tx: TransactionClient,
  ctx: TenantContext,
  designs: readonly DesignWithCover[],
): Promise<ReadonlyMap<string, DesignCover | null>> {
  if (designs.length === 0) return new Map();
  const photos = await tx.bouquetPhoto.findMany({
    where: {
      tenantId: ctx.tenantId,
      configurationId: { in: designs.map((design) => design.id) },
      status: 'ACTIVE',
    },
    select: { id: true, configurationId: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const photoOf = new Map<string, string>();
  for (const photo of photos) {
    if (!photoOf.has(photo.configurationId)) photoOf.set(photo.configurationId, photo.id);
  }
  const needImages = designs.filter(
    (design) => !photoOf.has(design.id) || toDesignCoverKind(design.coverKind) === 'AI',
  );
  const images = await currentDesignImagesTx(tx, ctx, needImages);
  return new Map(
    designs.map((design) => [
      design.id,
      designCover(
        { kind: toDesignCoverKind(design.coverKind), jobId: design.coverJobId },
        {
          photoId: photoOf.get(design.id) ?? null,
          currentJobIds: images.get(design.id)?.jobIds ?? [],
        },
      ),
    ]),
  );
}

interface CoverState {
  readonly photoId: string | null;
  readonly images: DesignImages;
  readonly cover: DesignCover | null;
}

/** Foto vera, immagini «di oggi» e copertina di un disegno. */
async function coverStateTx(
  tx: TransactionClient,
  ctx: TenantContext,
  design: DesignWithCover,
): Promise<CoverState> {
  const photo = await tx.bouquetPhoto.findFirst({
    where: { tenantId: ctx.tenantId, configurationId: design.id, status: 'ACTIVE' },
    select: { id: true },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const images = (await currentDesignImagesTx(tx, ctx, [design])).get(design.id) ?? {
    jobIds: [],
  };
  const photoId = photo?.id ?? null;
  return {
    photoId,
    images,
    cover: designCover(
      { kind: toDesignCoverKind(design.coverKind), jobId: design.coverJobId },
      { photoId, currentJobIds: images.jobIds },
    ),
  };
}

/**
 * La copertina di un disegno attivo, per la riga di preventivo o d'ordine che nasce da lui
 * (ADR-098): la riga ne copia solo questa. null se il disegno non c'è o non ha immagini.
 */
export async function designCoverTx(
  tx: TransactionClient,
  ctx: TenantContext,
  configurationId: string,
): Promise<DesignCover | null> {
  const design = await findDesignTx(tx, ctx, configurationId, { active: true });
  return design ? (await coverStateTx(tx, ctx, design)).cover : null;
}

// -----------------------------------------------------------------------------
// «Usa come copertina» e «Torna automatica»
// -----------------------------------------------------------------------------

/**
 * Sceglie la copertina di un disegno attivo (`AUTO` la toglie). La foto vera vale solo se c'è;
 * un'immagine solo se è della stessa fioreria e della composizione di oggi (anche nata da un
 * disegno uguale). Chi usa il Diseñador la sceglie, come genera le immagini.
 */
export async function setDesignCover(
  ctx: TenantContext,
  configurationId: string,
  rawInput: unknown,
): Promise<DesignCover | null> {
  requirePermission(ctx, 'builder:use');
  if (!isUuid(configurationId)) throw new NotFoundError('BouquetConfiguration');
  const parsed = designCoverSchema.safeParse(rawInput);
  if (!parsed.success) throw new ValidationError(toFieldErrors(parsed.error));
  const input = parsed.data;

  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'bouquetBuilder', tx);
    // Una scelta alla volta per disegno: due clic insieme non si incrociano.
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT "id" FROM "BouquetConfiguration"
      WHERE "tenantId" = ${ctx.tenantId}::uuid AND "id" = ${configurationId}::uuid
        AND "origin" = 'SHOP' AND "status" = 'ACTIVE'
      FOR UPDATE`;
    if (locked.length === 0) return { missing: 'design' as const };
    const design = await findDesignTx(tx, ctx, configurationId, { active: true });
    if (!design) return { missing: 'design' as const };
    if (input.jobId !== null) {
      const job = await tx.aiJob.findFirst({
        where: { id: input.jobId, tenantId: ctx.tenantId },
        select: { id: true },
      });
      if (!job) return { missing: 'job' as const };
    }
    const state = await coverStateTx(tx, ctx, design);
    if (input.kind === 'PHOTO' && state.photoId === null) {
      throw new ConflictError('builder_cover_no_photo');
    }
    if (
      input.kind === 'AI' &&
      (input.jobId === null || !state.images.jobIds.includes(input.jobId))
    ) {
      throw new ConflictError('builder_cover_outdated');
    }
    if (design.coverKind !== input.kind || design.coverJobId !== input.jobId) {
      // La copertina non cambia il disegno: «Modificato il» e l'ordine dell'elenco restano.
      await tx.$executeRaw`
        UPDATE "BouquetConfiguration"
        SET "coverKind" = ${input.kind}, "coverJobId" = ${input.jobId}::uuid
        WHERE "tenantId" = ${ctx.tenantId}::uuid AND "id" = ${configurationId}::uuid`;
      await recordAudit(tx, ctx, {
        action: AUDIT_ACTIONS.builderCoverSet,
        entityType: 'BouquetConfiguration',
        entityId: configurationId,
        metadata: { name: design.name, kind: input.kind ?? 'AUTO' },
      });
    }
    return {
      cover: designCover(
        { kind: input.kind, jobId: input.jobId },
        { photoId: state.photoId, currentJobIds: state.images.jobIds },
      ),
    };
  });
  if ('missing' in result) {
    return result.missing === 'job' && input.jobId !== null
      ? notFound(ctx, 'AiJob', input.jobId)
      : notFound(ctx, 'BouquetConfiguration', configurationId);
  }
  return result.cover;
}

// -----------------------------------------------------------------------------
// «Tutte le versioni»
// -----------------------------------------------------------------------------

export interface DesignVersionDto {
  readonly jobId: string;
  readonly createdAt: Date;
  /** EXACT: dalle foto dei fiori, con i numeri verificati; PROMPT: descritta a parole. */
  readonly mode: PreviewMode;
  readonly verified: boolean | null;
  /** Immagine simulata (solo sviluppo e test): la pagina lo dichiara. */
  readonly simulated: boolean;
  /** Della composizione di oggi: può fare da copertina. false = «Composizione di prima». */
  readonly current: boolean;
  /** È la copertina adesso. */
  readonly isCover: boolean;
}

export interface DesignVersionsDto {
  readonly versions: readonly DesignVersionDto[];
  /** Ci sono immagini più vecchie oltre le ultime `DESIGN_VERSIONS_LIMIT`. */
  readonly more: boolean;
  readonly cover: DesignCover | null;
}

/** Le immagini del disegno e della sua composizione di oggi, dalla più nuova (anche archiviato). */
export async function listDesignVersions(
  ctx: TenantContext,
  configurationId: string,
): Promise<DesignVersionsDto> {
  requirePermission(ctx, 'builder:use');
  if (!isUuid(configurationId)) throw new NotFoundError('BouquetConfiguration');
  const result = await withTenantContext(getDb(), ctx, async (tx) => {
    await requireEntitlement(ctx, 'bouquetBuilder', tx);
    const design = await findDesignTx(tx, ctx, configurationId, { active: false });
    if (!design) return null;
    const state = await coverStateTx(tx, ctx, design);
    const current = new Set(state.images.jobIds);
    const where = {
      tenantId: ctx.tenantId,
      feature: 'BOUQUET_PREVIEW' as const,
      status: 'SUCCEEDED' as const,
      outputKey: { not: null },
    };
    const select = { id: true, createdAt: true, provider: true, input: true, output: true };
    const order = [{ createdAt: 'desc' as const }, { id: 'desc' as const }];
    // Quelle dei fiori di oggi ci sono sempre (si possono scegliere come copertina); il resto sono
    // le più nuove del disegno, fino a 30 in tutto.
    const today = await tx.aiJob.findMany({
      where: { ...where, id: { in: [...current] } },
      select,
      orderBy: order,
      take: DESIGN_VERSIONS_LIMIT,
    });
    const room = DESIGN_VERSIONS_LIMIT - today.length;
    const before = await tx.aiJob.findMany({
      where: { ...where, bouquetConfigurationId: design.id, id: { notIn: [...current] } },
      select,
      orderBy: order,
      take: room + 1,
    });
    const jobs = [...today, ...before.slice(0, room)].sort(
      (a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id),
    );
    const coverJobId = state.cover?.kind === 'AI' ? state.cover.jobId : null;
    return {
      versions: jobs.map((job) => {
        const facts = previewImageFacts(job);
        return {
          jobId: job.id,
          createdAt: job.createdAt,
          mode: facts.mode,
          verified: facts.verified,
          simulated: facts.simulated,
          current: current.has(job.id),
          isCover: job.id === coverJobId,
        };
      }),
      more: before.length > room || current.size > today.length,
      cover: state.cover,
    };
  });
  if (!result) return notFound(ctx, 'BouquetConfiguration', configurationId);
  return result;
}
